/**
 * check-upstream.mjs — 每天實際抓一次每個資料集，抓出「上游悄悄改了」的情況。
 *
 * 目錄刷新（refresh-catalog）只比對 swagger 的欄位定義，從不抓資料本身。2026-09-26
 * 逐一實測才發現期交所有兩個端點已經改回 CSV，查它們一律失敗，而且壞了多久沒人知道；
 * 同一天也發現漲跌家數表停在三個多月前。這支腳本把那次手動實測變成排程：
 *
 *   - format：回的不是 JSON，而且不是程式讀得了的 CSV（表頭對應規則見
 *     src/csv-header.mjs，與執行期共用同一份）→ 上游改了格式，工具正在失敗
 *   - http：狀態碼不是 2xx，或連線失敗（重試後仍然）
 *   - empty：必定有資料的主檔回 0 筆
 *   - stale：每日更新的表，最新日期落後超過容許天數
 *   - size：回應大小超過執行期上限（src/twse.ts 的 MAX_BODY_BYTES）的 85%。超過上限時
 *     讀那個資料集的呼叫會失敗，而上游照樣回 200，其他檢查看不出來（#212）
 *
 * 端點在 JSON 與 CSV 之間切換不算問題（期交所與證交所都發生過）：程式 JSON 優先、CSV 照規則讀，兩種都讀得了。
 *
 * ALWAYS_POPULATED、MAX_BODY_BYTES 與 src/twse.ts 各有一份，由 test/catalog.test.ts 斷言一致——腳本是
 * .mjs、程式是 .ts，這是 repo 既有的作法（見 check-catalog.mjs 的 REQUIRED）。
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { bodyEncoding, headerMatches } from "../src/csv-header.mjs";
import { quoted } from "./report-text.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 與 src/twse.ts 的 ALWAYS_POPULATED 一致。 */
export const ALWAYS_POPULATED = [
  "opendata/t187ap47_L",
  "exchangeReport/STOCK_DAY_ALL",
  "ETFReport/ETFRank",
  "opendata/t187ap03_L",
  "exchangeReport/BWIBBU_ALL",
  "opendata/t187ap05_L",
  "opendata/t187ap45_L",
  "opendata/t187ap06_L_ci",
  "opendata/t187ap07_L_ci",
  "opendata/t187ap33_L",
  "exchangeReport/MI_INDEX",
  "exchangeReport/MI_MARGN",
  "SBL/TWT96U",
  "taifex/DailyMarketReportFut",
];

/**
 * 每日更新、而且工具直接依賴的表：最新日期落後超過 maxAgeDays 就算停擺。
 * 12 天涵蓋最長的連假（農曆年約 9 天）加上週末。
 */
export const FRESHNESS = [
  { id: "exchangeReport/STOCK_DAY_ALL", field: "Date" },
  { id: "exchangeReport/BWIBBU_ALL", field: "Date" },
  { id: "exchangeReport/MI_INDEX", field: "日期" },
  { id: "exchangeReport/MI_INDEX20", field: "Date" },
  { id: "taifex/PutCallRatio", field: "Date" },
  { id: "taifex/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate", field: "Date" },
];
export const MAX_AGE_DAYS = 12;

/** 與 src/twse.ts 的 MAX_BODY_BYTES 一致。 */
export const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** 預警門檻。資料集每天在長，留一段時間在真的失敗之前處理。 */
export const SIZE_WARN_RATIO = 0.85;

export function datasetUrl(id) {
  return id.startsWith("taifex/")
    ? `https://openapi.taifex.com.tw/v1/${id.slice("taifex/".length)}`
    : `https://openapi.twse.com.tw/v1/${id}`;
}

/** 民國七碼或西元八碼 → Date（UTC 午夜）。認不出回 null。 */
export function parseDate(v) {
  const s = String(v ?? "").trim();
  let m = /^(19|20)(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (m) return new Date(Date.UTC(Number(m[1] + m[2]), Number(m[3]) - 1, Number(m[4])));
  m = /^(\d{2,3})(\d{2})(\d{2})$/.exec(s);
  if (m) return new Date(Date.UTC(Number(m[1]) + 1911, Number(m[2]) - 1, Number(m[3])));
  return null;
}

/** HTML 頁面在報告裡留多少字。夠看出是哪一種頁面，又不會把整頁灌進公開的 issue。 */
const HTML_ECHO_LIMIT = 600;

/** CSV 的表頭列。健檢與目錄刷新（scripts/refresh-catalog.mjs）共用，兩邊看到的表頭才一樣。 */
export function csvHeader(body) {
  return body.replace(/^\uFEFF/, "").split(/\r?\n/)[0].split(",");
}

/** 上游的 CSV 程式讀不讀得了：與執行期（src/twse.ts 的 csvSpecFor）同一個判準。 */
function readableCsv(id, body, catalog) {
  const fields = catalog[id]?.fields;
  if (!fields) return false;
  return headerMatches(csvHeader(body), Object.values(fields));
}

/**
 * 純函式：依回應判定問題。回傳 null 代表健康，否則 { kind, detail }。
 * `now` 與 `catalog` 由呼叫端給，測試才不會隨執行日期或目錄內容改變。
 * `maxBodyBytes` 可以換掉，測試才不必造一份幾十 MB 的 body。
 *
 * @param {string} id
 * @param {{ status: number, body: string, rechecked?: boolean, contentType?: string }} response
 * @param {Date} now
 * @param {Record<string, any>} catalog
 * @param {number} [maxBodyBytes]
 */
export function classify(id, { status, body, rechecked, contentType }, now, catalog, maxBodyBytes = MAX_BODY_BYTES) {
  // status 0 是 fetchBody 重試後仍連不上，body 是錯誤訊息。rechecked 是 sweep 掃完後重抓過、仍然連不上。
  if (status === 0) {
    return { kind: "http", detail: `連線失敗：${quoted(body, 200)}${rechecked ? "（全部掃完後重抓一次，仍然失敗）" : ""}` };
  }
  if (status < 200 || status >= 300) return { kind: "http", detail: `HTTP ${status}` };
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    if (readableCsv(id, body, catalog)) return null;
    const type = contentType ? `content-type ${quoted(contentType, 80)}` : "沒有 content-type";
    // HTTP 200 加一張 HTML 頁面：不是表頭不符，是上游根本沒有回資料。2026-11 的排程健檢有 11 筆這種回應，
    // 當時只留了第一行（每一筆都是同一個 <html><head><meta …>），看不出是維護頁、擋機器人的頁面還是別的。
    // 所以留下狀態碼、content-type、大小與開頭一段（不只第一行）。上游的文字經過 quoted() 才進報告。
    if (/^\s*</.test(body.replace(/^\uFEFF/, ""))) {
      return {
        kind: "format",
        detail:
          `HTTP ${status} 卻回 HTML 頁面，不是資料（${type}，${Buffer.byteLength(body, "utf8")} bytes）。` +
          `開頭：${quoted(body.slice(0, 4000), HTML_ECHO_LIMIT)}`,
      };
    }
    // 完整表頭與欄數：要判斷是該刷新目錄還是補規則，就得看得到整行；截斷的話只能確認「有不符」。
    // 上限 500 字。表頭是上游的文字，包成行內程式碼才進報告。
    const first = body.replace(/^\uFEFF/, "").split(/\r?\n/)[0].trim();
    const want = Object.keys(catalog[id]?.fields ?? {}).length;
    return {
      kind: "format",
      detail: `回的不是 JSON，也不是讀得了的 CSV（表頭對不上目錄；${type}）。表頭 ${first.split(",").length} 欄、目錄 ${want} 欄：${quoted(first, 500)}`,
    };
  }
  // 與執行期（src/twse.ts 的 fetchDataset）同一個判準：不是陣列就是上游的錯誤回應。
  if (!Array.isArray(data)) {
    return { kind: "format", detail: `回的 JSON 不是陣列，是上游的錯誤回應：${quoted(body, 200)}` };
  }
  const rows = data;
  if (rows.length === 0 && ALWAYS_POPULATED.includes(id)) {
    return { kind: "empty", detail: "必定有資料的主檔回 0 筆" };
  }
  const fresh = FRESHNESS.find((f) => f.id === id);
  if (fresh && rows.length) {
    const dates = rows.map((r) => parseDate(r?.[fresh.field])).filter(Boolean);
    if (!dates.length) return { kind: "stale", detail: `找不到可解析的 ${fresh.field}` };
    const latest = new Date(Math.max(...dates.map((d) => d.getTime())));
    const age = Math.floor((now.getTime() - latest.getTime()) / 86_400_000);
    if (age > MAX_AGE_DAYS) {
      return { kind: "stale", detail: `最新日期 ${latest.toISOString().slice(0, 10)}，落後 ${age} 天` };
    }
  }
  // 排在最後：其他幾種是「現在就壞了」，這一項多半是預警。
  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes > maxBodyBytes * SIZE_WARN_RATIO) {
    const pct = ((bytes / maxBodyBytes) * 100).toFixed(1);
    const limit = `${(maxBodyBytes / 1024 / 1024).toFixed(0)} MiB`;
    return {
      kind: "size",
      detail:
        bytes > maxBodyBytes
          ? `回應 ${bytes.toLocaleString("en-US")} bytes，已超過執行期上限 ${limit}（${pct}%），讀這個資料集的呼叫正在失敗`
          : `回應 ${bytes.toLocaleString("en-US")} bytes，是執行期上限 ${limit} 的 ${pct}%，超過上限後讀這個資料集的呼叫會失敗`,
    };
  }
  return null;
}

/**
 * 抓一個資料集，最多試三次。會重試的與執行期（src/twse.ts 的 fetchWithRetry）相同：網路錯誤、429、5xx。
 * 5xx 多半是交易所的 CDN 快取過期、源站來不及回（504）；第一次請求會把快取暖起來，再抓通常就好。
 * 健檢不重試這個的話，工具實際上讀得到的資料集也會被回報成異常。
 * 三次都是 5xx 就照實回最後的狀態碼；4xx 不會自己好，不重試。`wait` 可以換掉，測試才不必真的等。
 *
 * @param {string} id
 * @param {{ wait?: (ms: number) => Promise<unknown> }} [options]
 * @returns {Promise<{ status: number, body: string, contentType?: string }>}
 */
export async function fetchBody(id, { wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last;
  let response;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(datasetUrl(id), {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(120_000),
      });
      // 與執行期（src/twse.ts 的 readCapped）同一個編碼判準，只看開頭一小段。
      const bytes = new Uint8Array(await res.arrayBuffer());
      const body = new TextDecoder(bodyEncoding(bytes.subarray(0, 4096))).decode(bytes);
      response = { status: res.status, body, contentType: res.headers.get("content-type") ?? "" };
      if (res.status !== 429 && res.status < 500) return response;
    } catch (e) {
      last = e;
      response = undefined;
    }
    if (attempt < 3) await wait(2000 * attempt);
  }
  return response ?? { status: 0, body: String(last?.message ?? last) };
}

/**
 * 把每個資料集抓一遍；連不上的那些（逾時與其他網路錯誤），等全部抓完後再抓一次。
 *
 * 為什麼重抓：交易所的 CDN 快取過期時，大型資料集（`opendata/t187ap37_L` 45 MB 等）要很久才傳完，
 * 第一個去抓的人會逾時。2026-11-02 到 11-13 的 12 次排程健檢有 11 次失敗，逾時類集中在三個大型資料集，
 * 而正式環境同一時間讀得到。觀察到的現象是「逾時之後再抓就命中快取」，所以隔一段時間再抓一次，
 * 仍然逾時才算真的抓不到。
 *
 * 其他網路錯誤也重抓：2026-12-18 的排程健檢裡，`taifex/DailyMarketReportOpt` 傳到一半被切斷（`terminated`），
 * fetchBody 在幾秒內的三次都失敗，事後手動抓與重跑都正常。上游短暫不穩會持續超過那幾秒，
 * 隔幾分鐘（全部掃完）再抓一次才分得出是一時的還是真的壞了。
 *
 * 持續的 5xx 不重抓，照實回報。重抓用的是同一個 fetchDataset，沒有放寬逾時：
 * 冷快取到底要多久才傳完沒有量到（2026-11-13 試過，CDN 當時都是命中，查詢參數也繞不過），
 * 所以把每次重抓隔了多久、有沒有恢復記下來，讓排程的執行紀錄累積這個數字。
 *
 * 回傳每個資料集最後的回應，以及重抓了哪些。fetchDataset、now 可以換掉，測試才不必連外或等時間。
 */
export async function sweep(ids, { fetchDataset = fetchBody, now = Date.now, concurrency = 4 } = {}) {
  const responses = new Map();
  const failedAt = new Map();
  let next = 0;
  // 同時 4 條：對上游客氣一點，這是每日一次的健檢，不趕時間。
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < ids.length) {
        const id = ids[next++];
        const r = await fetchDataset(id);
        responses.set(id, r);
        if (r.status === 0) failedAt.set(id, now());
      }
    }),
  );
  const rechecked = [];
  for (const [id, at] of failedAt) {
    const r = await fetchDataset(id);
    const recovered = r.status !== 0;
    responses.set(id, recovered ? r : { ...r, rechecked: true });
    rechecked.push({ id, recovered, seconds: Math.round((now() - at) / 1000) });
  }
  return { responses, rechecked };
}

async function main() {
  const catalog = JSON.parse(await readFile(path.join(ROOT, "src/catalog.generated.json"), "utf-8"));
  const ids = Object.keys(catalog);
  const { responses, rechecked } = await sweep(ids);
  const problems = [];
  for (const id of ids) {
    const p = classify(id, responses.get(id), new Date(), catalog);
    if (p) problems.push({ id, ...p });
  }
  // 重抓的結果印在 log，不進報告：恢復的不是問題，沒恢復的已經在問題清單裡。
  for (const r of rechecked) {
    console.log(`重抓 ${r.id}：${r.recovered ? "恢復" : "仍然連不上"}（第一次失敗後 ${r.seconds} 秒）`);
  }
  problems.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const lines = [
    `實測 ${ids.length} 個資料集，${problems.length} 個有問題。`,
    "",
    ...problems.map((p) => `- \`${p.kind}\` \`${p.id}\`：${p.detail}`),
  ];
  const report = lines.join("\n");
  await writeFile(path.join(ROOT, "upstream-report.md"), report + "\n");
  console.log(report);
  if (problems.length) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
