/**
 * archive.ts — 每日把開放資料存進 D1，自己累積歷史：日成交資訊（daily_quotes）、
 * 本益比／殖利率／股價淨值比（pe_daily）、融資融券餘額（margin_daily），
 * 以及期交所算出的籌碼快訊淨部位（chips_daily，scope="chips" 用來算未平倉增減）。
 *
 * 證交所與期交所 OpenAPI 只有最新一個交易日，「這個月漲了多少」答不了；歷史只能從開始存的那天起累積。
 * 只存 OpenAPI（政府資料開放授權）的資料，不存即時報價，也不存任何使用者資訊。
 *
 * 資安：寫入只由 Cron 觸發（server.ts 的 scheduled），沒有任何 HTTP 路由能寫入；
 * SQL 一律參數綁定，不拼接字串。
 *
 * D1 的兩個限制決定了寫法：每個查詢最多 100 個綁定參數（免費、付費方案相同），
 * 每次執行最多 50 個 D1 查詢（免費方案；付費方案是 1,000，2026-10-31 查證，帳戶已升級付費）。
 * 一天約 1,100–1,400 檔 × 6–15 欄，逐列或多列 VALUES 都會超過綁定參數上限；所以整天的資料轉成一個 JSON 參數，
 * 用一條 INSERT … SELECT … FROM json_each(?) 寫入。每張表兩個查詢（建表、寫入），整次共八個。
 *
 * 主鍵是（代號、交易日），交易日取自資料本身，不用執行當下的時間：一天跑兩次、上游還沒更新
 * 而拿到前一天的資料，都只是覆寫同一批列。唯一的例外是融資融券——上游那份沒有日期欄位，
 * 借用同一次抓到的日成交資訊的交易日（假設與對帳方法見 docs/adr/0003-d1-daily-archive.md）。
 */
import { buildChipsMarket, chipsPositions, num, rocToIso, type ChipsPositions, type Row } from "./core";
import {
  DS_DAY, DS_INST_CALL_PUT, DS_INST_CONTRACTS, DS_MARGIN, DS_PE, fetchDataset,
} from "./twse";

const SCHEMA = `CREATE TABLE IF NOT EXISTS daily_quotes (
  code TEXT NOT NULL,
  date TEXT NOT NULL,
  name TEXT,
  open REAL,
  high REAL,
  low REAL,
  close REAL,
  change REAL,
  volume INTEGER,
  value INTEGER,
  trades INTEGER,
  PRIMARY KEY (code, date)
) WITHOUT ROWID`;

const INSERT = `INSERT OR REPLACE INTO daily_quotes
  (code, date, name, open, high, low, close, change, volume, value, trades)
SELECT
  json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
  json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'),
  json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'),
  json_extract(value, '$[9]'), json_extract(value, '$[10]')
FROM json_each(?1)`;

type QuoteTuple = [string, string, string | null, ...(number | null)[]];

/** 日成交資訊的一列 → 存檔的一列。代號或日期缺漏的列丟掉：主鍵不能是空的。 */
export function quoteTuples(rows: Row[]): QuoteTuple[] {
  const out: QuoteTuple[] = [];
  for (const r of rows) {
    const code = String(r["Code"] ?? "").trim();
    const date = rocToIso(r["Date"]);
    if (!code || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    out.push([
      code,
      date,
      String(r["Name"] ?? "").trim() || null,
      num(r["OpeningPrice"]),
      num(r["HighestPrice"]),
      num(r["LowestPrice"]),
      num(r["ClosingPrice"]),
      num(r["Change"]),
      num(r["TradeVolume"]),
      num(r["TradeValue"]),
      num(r["Transaction"]),
    ]);
  }
  return out;
}

type PeTuple = [string, string, string | null, number | null, number | null, number | null];

/** 本益比、殖利率、股價淨值比的一列 → 存檔的一列。空字串（例如虧損公司沒有本益比）是 null，不是 0。 */
export function peTuples(rows: Row[]): PeTuple[] {
  const out: PeTuple[] = [];
  for (const r of rows) {
    const code = String(r["Code"] ?? "").trim();
    const date = rocToIso(r["Date"]);
    if (!code || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    out.push([
      code,
      date,
      String(r["Name"] ?? "").trim() || null,
      num(r["PEratio"]),
      num(r["DividendYield"]),
      num(r["PBratio"]),
    ]);
  }
  return out;
}

type MarginTuple = [string, string, string | null, ...(number | string | null)[]];

/**
 * 融資融券餘額的一列 → 存檔的一列。上游這份沒有日期欄位，所以日期由呼叫端給
 * （用同一次抓到的日成交資訊的交易日，見 archiveDaily）。不存「前日餘額」：它就是前一天存的
 * 「今日餘額」，存了就沒辦法拿它對帳日期有沒有標錯。註記只有空白或符號，空白存成 null。
 */
export function marginTuples(rows: Row[], date: string): MarginTuple[] {
  const out: MarginTuple[] = [];
  for (const r of rows) {
    const code = String(r["股票代號"] ?? "").trim();
    if (!code) continue;
    out.push([
      code,
      date,
      String(r["股票名稱"] ?? "").trim() || null,
      num(r["融資買進"]),
      num(r["融資賣出"]),
      num(r["融資現金償還"]),
      num(r["融資今日餘額"]),
      num(r["融資限額"]),
      num(r["融券買進"]),
      num(r["融券賣出"]),
      num(r["融券現券償還"]),
      num(r["融券今日餘額"]),
      num(r["融券限額"]),
      num(r["資券互抵"]),
      String(r["註記"] ?? "").trim() || null,
    ]);
  }
  return out;
}

const SCHEMA_PE = `CREATE TABLE IF NOT EXISTS pe_daily (
  code TEXT NOT NULL,
  date TEXT NOT NULL,
  name TEXT,
  pe_ratio REAL,
  dividend_yield REAL,
  pb_ratio REAL,
  PRIMARY KEY (code, date)
) WITHOUT ROWID`;

const INSERT_PE = `INSERT OR REPLACE INTO pe_daily
  (code, date, name, pe_ratio, dividend_yield, pb_ratio)
SELECT
  json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
  json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]')
FROM json_each(?1)`;

const SCHEMA_MARGIN = `CREATE TABLE IF NOT EXISTS margin_daily (
  code TEXT NOT NULL,
  date TEXT NOT NULL,
  name TEXT,
  margin_buy INTEGER,
  margin_sell INTEGER,
  margin_repay INTEGER,
  margin_balance INTEGER,
  margin_limit INTEGER,
  short_buy INTEGER,
  short_sell INTEGER,
  short_repay INTEGER,
  short_balance INTEGER,
  short_limit INTEGER,
  offset_qty INTEGER,
  note TEXT,
  PRIMARY KEY (code, date)
) WITHOUT ROWID`;

const INSERT_MARGIN = `INSERT OR REPLACE INTO margin_daily
  (code, date, name, margin_buy, margin_sell, margin_repay, margin_balance, margin_limit,
   short_buy, short_sell, short_repay, short_balance, short_limit, offset_qty, note)
SELECT
  json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
  json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'),
  json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'),
  json_extract(value, '$[9]'), json_extract(value, '$[10]'), json_extract(value, '$[11]'),
  json_extract(value, '$[12]'), json_extract(value, '$[13]'), json_extract(value, '$[14]')
FROM json_each(?1)`;

type TableResult = { rows: number; dates: string[]; error?: string };

async function writeTable(db: D1Database, schema: string, insert: string, tuples: unknown[][]): Promise<TableResult> {
  await db.prepare(schema).run();
  if (tuples.length) await db.prepare(insert).bind(JSON.stringify(tuples)).run();
  return { rows: tuples.length, dates: [...new Set(tuples.map((t) => String(t[1])))].sort() };
}

/** 一張表的抓取＋寫入；任何一步出錯都只記在這張表的結果裡，不影響其他張。 */
async function archiveOne(run: () => Promise<TableResult>): Promise<TableResult> {
  try {
    return await run();
  } catch (e) {
    return { rows: 0, dates: [], error: e instanceof Error ? e.message : String(e) };
  }
}

const SCHEMA_CHIPS = `CREATE TABLE IF NOT EXISTS chips_daily (
  date TEXT PRIMARY KEY,
  tx_foreign INTEGER,
  call_foreign INTEGER,
  put_foreign INTEGER,
  mtx_retail INTEGER,
  tmf_retail INTEGER
) WITHOUT ROWID`;

// 排程一天跑兩次：第二次某份上游壞了算出 null，不能蓋掉第一次存好的數字。
const UPSERT_CHIPS = `INSERT INTO chips_daily (date, tx_foreign, call_foreign, put_foreign, mtx_retail, tmf_retail)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(date) DO UPDATE SET
  tx_foreign = COALESCE(excluded.tx_foreign, tx_foreign),
  call_foreign = COALESCE(excluded.call_foreign, call_foreign),
  put_foreign = COALESCE(excluded.put_foreign, put_foreign),
  mtx_retail = COALESCE(excluded.mtx_retail, mtx_retail),
  tmf_retail = COALESCE(excluded.tmf_retail, tmf_retail)`;

/**
 * 籌碼快訊的淨部位，用與 scope="chips" 同一個 buildChipsMarket 算，存的與回應的定義一致。
 * 淨部位只用到兩張法人表；Put/Call 比與行情表（多空比的分母）不存，不抓。
 * 有欄位算不出來時照樣寫入其他欄位，但結果帶 error，讓這次排程標成失敗，缺的那幾欄才有人知道。
 */
async function archiveChips(db: D1Database): Promise<TableResult> {
  const failed: string[] = [];
  const [instContracts, instCallPut] = await Promise.all(
    [DS_INST_CONTRACTS, DS_INST_CALL_PUT].map((ds) =>
      fetchDataset(ds).catch((e: unknown) => (failed.push(`${ds}（${e instanceof Error ? e.message : String(e)}）`), [] as Row[])),
    ),
  );
  const p = chipsPositions(buildChipsMarket({ instContracts, instCallPut, pcr: [], futDaily: [] }, [], []));
  if (!p) {
    const why = failed.length ? `取得失敗：${failed.join("、")}` : "取得成功但沒有日期";
    throw new Error(`三大法人各期貨契約沒有取得或沒有日期，籌碼快訊不存（${why}）`);
  }
  await db.prepare(SCHEMA_CHIPS).run();
  await db
    .prepare(UPSERT_CHIPS)
    .bind(p.date, p.tx_foreign, p.call_foreign, p.put_foreign, p.mtx_retail, p.tmf_retail)
    .run();
  const missing = Object.entries(p).filter(([, v]) => v === null).map(([k]) => k);
  const result: TableResult = { rows: 1, dates: [p.date] };
  if (failed.length || missing.length) {
    result.error = [failed.length && `取得失敗：${failed.join("、")}`, missing.length && `算不出來的欄位：${missing.join("、")}`]
      .filter(Boolean)
      .join("；");
  }
  return result;
}

const PREV_CHIPS = `SELECT date, tx_foreign, call_foreign, put_foreign, mtx_retail, tmf_retail
FROM chips_daily WHERE date < ?1 ORDER BY date DESC LIMIT 1`;

/**
 * date 之前最近一筆籌碼存檔（只讀一列）。D1 沒綁定、出錯或表還沒建（讀取端先於第一次排程部署）時回
 * unavailable，錯誤內容不外洩、不寫 log，與 stockHistory 相同。
 */
export async function previousChips(
  db: D1Database | undefined,
  date: string,
): Promise<{ prev: ChipsPositions | null; unavailable?: string }> {
  const unavailable = "籌碼存檔暫時無法取得，增減不計算。";
  if (!db) return { prev: null, unavailable };
  try {
    return { prev: (await db.prepare(PREV_CHIPS).bind(date).first<ChipsPositions>()) ?? null };
  } catch {
    return { prev: null, unavailable };
  }
}

/**
 * 每日存檔：日成交資訊、本益比殖利率股價淨值比、融資融券餘額、籌碼快訊，四張表。
 * 融資融券那份上游沒有日期欄位，日期用同一次抓到的日成交資訊的交易日。
 * 各表各自成敗：一份上游壞了，其他照存。
 */
export async function archiveDaily(
  db: D1Database,
): Promise<{ daily_quotes: TableResult; pe_daily: TableResult; margin_daily: TableResult; chips_daily: TableResult }> {
  let day = "";
  const daily_quotes = await archiveOne(async () => {
    const quotes = quoteTuples(await fetchDataset(DS_DAY));
    day = quotes.map((t) => t[1]).sort().at(-1) ?? "";
    return writeTable(db, SCHEMA, INSERT, quotes);
  });
  const pe_daily = await archiveOne(async () =>
    writeTable(db, SCHEMA_PE, INSERT_PE, peTuples(await fetchDataset(DS_PE))),
  );
  const margin_daily = await archiveOne(async () => {
    // 沒有交易日可借就不寫：標成空日期或亂猜的日期，比沒有資料更糟。
    if (!day) throw new Error("融資融券沒有日期欄位，要借日成交資訊的交易日，但這次日成交資訊沒有取得，所以不存");
    return writeTable(db, SCHEMA_MARGIN, INSERT_MARGIN, marginTuples(await fetchDataset(DS_MARGIN), day));
  });
  const chips_daily = await archiveOne(() => archiveChips(db));
  return { daily_quotes, pe_daily, margin_daily, chips_daily };
}

/** 存檔開始的日期（第一筆正式存檔）。歷史不足時照實說從哪天開始，不必為此多查一次 MIN(date)。 */
export const ARCHIVE_SINCE = "2026-09-29";

/** 本益比與融資融券開始存檔的交易日（比價量晚）。更早的日子，歷史裡這幾個欄位是 null。 */
export const ARCHIVE_PE_MARGIN_SINCE = "2026-10-20";

// 價量是主表（LEFT JOIN）：某天有價量但沒有本益比／融資融券（存檔開始得比較晚）時，那天照樣回來，
// 多出的欄位是 NULL；列數永遠等於價量的筆數，所以讀取量是 N 列的三倍，不會更多。
const HISTORY_PRICE_ONLY = `SELECT date, open, high, low, close, change, volume
FROM daily_quotes WHERE code = ?1 ORDER BY date DESC LIMIT ?2`;

const HISTORY = `SELECT q.date, q.open, q.high, q.low, q.close, q.change, q.volume,
  p.pe_ratio, p.dividend_yield, p.pb_ratio, m.margin_balance, m.short_balance
FROM daily_quotes q
LEFT JOIN pe_daily p ON p.code = q.code AND p.date = q.date
LEFT JOIN margin_daily m ON m.code = q.code AND m.date = q.date
WHERE q.code = ?1 ORDER BY q.date DESC LIMIT ?2`;

/**
 * 某一檔最近 N 個交易日的價量（snapshot.stock 的 history_days）。
 *
 * 資安：只有這一條 SELECT，代號與筆數都是綁定參數；主鍵（code, date）讓它只讀 N 列，
 * 這是控制讀取列數的方式：免費方案每天 500 萬列的額度會被耗盡，付費方案改為每月 250 億列內含、
 * 超過依量計費（2026-10-31 查證，帳戶已升級付費），不再有硬上限，但仍是用量成本。
 * D1 出錯時回 null，錯誤訊息不外洩給回應，
 * 也不寫 log（隱私權政策承諾程式不記錄個別請求）。
 * 只回原始價量與整段期間的漲跌幅，不算技術指標（llms.txt 公開說明本服務不做技術指標）。
 */
export async function stockHistory(
  db: D1Database | undefined,
  code: string,
  days: number,
): Promise<{ history: Record<string, unknown> | null; caveat?: string }> {
  if (!db) return { history: null, caveat: "歷史資料暫時無法取得" };
  let rows: Record<string, unknown>[];
  try {
    rows = (await db.prepare(HISTORY).bind(code, days).all()).results ?? [];
  } catch {
    // 新表（pe_daily、margin_daily）還沒建——讀取端先於第一次排程部署，或那兩份上游一直壞著——
    // 不能因此拖垮原本好好的價量歷史：退回只讀價量，新欄位補 null。
    try {
      const plain = (await db.prepare(HISTORY_PRICE_ONLY).bind(code, days).all()).results ?? [];
      rows = plain.map((r) => ({ ...r, pe_ratio: null, dividend_yield: null, pb_ratio: null, margin_balance: null, short_balance: null }));
    } catch {
      return { history: null, caveat: "歷史資料暫時無法取得" };
    }
  }
  if (!rows.length) {
    return { history: null, caveat: `${code} 沒有存檔的歷史價量（存檔自 ${ARCHIVE_SINCE} 開始，只收上市股票與 ETF）` };
  }
  rows.reverse(); // 由舊到新
  const first = rows[0].close as number | null;
  const last = rows[rows.length - 1].close as number | null;
  const history = {
    "期間": `${rows[0].date} ～ ${rows[rows.length - 1].date}`,
    "交易日數": rows.length,
    "期間漲跌幅%": first && last && rows.length > 1 ? Math.round((last / first - 1) * 10000) / 100 : null,
    rows,
  };
  const caveats: string[] = [];
  if (rows.length < days) caveats.push(`存檔自 ${ARCHIVE_SINCE} 開始，目前只有 ${rows.length} 個交易日，少於要求的 ${days} 日`);
  if (rows.some((r) => String(r.date) < ARCHIVE_PE_MARGIN_SINCE)) {
    caveats.push(`本益比與融資融券自 ${ARCHIVE_PE_MARGIN_SINCE} 才開始存檔，更早的日子這幾個欄位是 null`);
  }
  return caveats.length ? { history, caveat: caveats.join("；") } : { history };
}
