*English ｜ [繁體中文](CHANGELOG.md)*

# Changelog

What changed in each version and how it affects you. Only user-visible changes are listed;
internal refactors, tests and doc fixes are left out. Each version links to the full diff on GitHub.

This is a hosted service, so **there is nothing to update on your side**: once a version is live,
your AI uses it on its next connection.

## Unreleased

- `snapshot.market` adds `scope="chips"`, a positioning brief. In one call it returns foreign investors' net open interest and net traded contracts in TAIEX futures and in TAIEX option calls and puts, retail net positions and long/short ratios in mini and micro TAIEX futures (retail net position ÷ market open interest), and the put/call ratio. Each position also carries 增減, its change in open interest from the previous trading day. The previous day's figures come from this service's daily archive, which only starts accumulating once this is deployed, so for the first trading day or two, or when the previous trading day was not archived, 增減 is null with an explanation. The existing scopes are unchanged. It does not include VIX.
- Market holidays for the rest of the year are known again near year end. TWSE replaces its holiday table with next year's before the year is over, and during that window the notes could only say closures "cannot be confirmed". The service now keeps its own copy of the current year's holidays, so the next trading day in the market overview and the explanation of a gap in the data list the closures as usual, and say they come from the stored copy.
- Fixed market-holiday notes that were wrong near year end. TWSE replaces its holiday table with next year's before the year is over; during that window the market overview said the table "does not have this year yet", and a gap in the data could be blamed on a late upstream update. The notes now say which year the table currently lists and that closures for the rest of this year cannot be confirmed.
- Fixed three cases where an upstream error could be read as "no data". `quote.realtime` used to return an extra empty quote with no code, counted in `count`, for a code that does not exist or is not on that market; it no longer does, and `caveats` names the code that came back empty. When the real-time quote site or the open data platform returns an error message instead of data, it used to be treated as zero rows or as one row (so a stock or ETF snapshot could state "not an ETF"); it now returns an error or says it cannot tell. The `source` note on snapshots and `quote.lookup` no longer refers to a `data` field those responses do not have, and an ETF snapshot with real-time quotes notes that `realtime` is not open data.
- Fixed four TAIFEX datasets that sometimes failed to load: the futures and options fee schedule, the list of single stock option underlyings, the market-wide position limits for single stock futures and equity options, and the interest rate futures margin table. When TAIFEX served these as CSV, the column names differed from its API documentation and one file was Big5-encoded, so `dataset.get` returned an error. Both cases now load.
- Text parameters now have format and length limits, and a call that exceeds them is rejected with the reason. `code` in `snapshot.etf` and `snapshot.stock` accepts only letters and digits, up to 10 characters (surrounding spaces are trimmed); a company name is rejected, so look the code up with `quote.lookup` first. `contract` in `snapshot.futures` is limited to 40 characters, `query` in `quote.lookup` to 60, and in `dataset.get` `code` to 64, field names (`sort_by`, `fields`, the `field` in `where`, keys in `match`) to 200, and `match` values to 100. Normal queries are well inside these limits, so nothing needs to change on your side.
- Fixed `dataset.get` sometimes failing on large datasets (for example yearly trading data for listed stocks, or the warrant summary tables): TWSE can take over a minute to regenerate them, and the server used to give up after 60 seconds. It now waits up to 150 seconds, and if that is still not enough the error explains why and suggests retrying later.
- Fixed TWSE data sometimes failing to load: the TWSE daily trading dataset for listed stocks switches between JSON and CSV, and while it served CSV the price and volume in the stock, ETF, market and movers snapshots showed a fetch failure. Both formats are now read.
- The homepage now has a Japanese version at `/ja`, and the language switcher at the top lists Traditional Chinese, English and Japanese so you can switch at any time.
- `llms.txt` (the summary file read by AI search and answer tools) now has Japanese: the summary and unofficial notice, how to connect, what it can and cannot answer, how often data updates, data sources and licence, related pages, and the title all have a Japanese counterpart. The connection section also gains the transport details in Chinese (Streamable HTTP, both the 2025 and 2026 protocol revisions, no JSON-RPC batches).
- The install section of the homepage (Chinese, English and Japanese) gains "Ask your AI to install it in one sentence": copy one sentence, paste it to the AI assistant you already use, and it works out the install method for your tool, asking you before it acts. There are also separate instructions for Claude Code, Claude on the web and desktop, Cursor, VS Code (GitHub Copilot), Codex CLI, Gemini CLI and clients that only support stdio, each with a one-click copy of the command or config.
- The website's web pages (homepage, `/en`, `/datasets`, `/privacy`) now use Google Analytics 4 to count page views and set a `_ga` cookie; the privacy policy is updated. MCP connections are unaffected: your AI assistant's tool calls and arguments do not go to Google Analytics, and no cookie is set.
- New page `/datasets` (Traditional Chinese only): all 275 TWSE and TAIFEX open datasets listed by topic, so you can see what your AI can look up. It is linked from the footer of the Chinese homepage.
- The stock snapshot's `history_days` now adds each day's P/E, dividend yield, P/B, margin balance and short balance (P/E and margin data are archived only from 2026-10-20; earlier days are null).
- Added the site icon: `/favicon.ico`, `/favicon.svg` and an iOS home-screen icon, so browser tabs and bookmarks no longer show a blank icon.
- Homepage redesign (English and Chinese): a new hero, an illustrative chat, a key-figures strip, "What you can ask" as cards, and better dark-mode and mobile reading. Content and URLs are unchanged.
- Added `snapshot.movers`: the previous trading day's top gainers and losers among TWSE-listed stocks, ranked by percentage change (top 10 by default, up to 30), plus how many closed limit-up and limit-down. Asking for a gainers list used to rank by price change in points, which puts high-priced stocks first; limit-up and limit-down are derived from the previous close and the tick size. Listed stocks only (no ETFs); OTC (TPEx) is not covered.
- The homepage install guide was rewritten: setup now comes first, the URL can be copied right at the step that needs it, and success is judged by a visible tool call and data date rather than any price; it adds a "Did not work?" checklist, a note for phone readers, and how to add it in ChatGPT.
- The homepage now states plainly that the connector cannot touch your money: it only reads public data, cannot place orders or reach your brokerage account, and explains how to remove it.

## [0.15.0] - 2026-09-30

- The stock snapshot adds `history_days`: the last N trading days of closing prices and volume with the period change. The exchange's open data only has the latest day, so these come from this service's own daily archive, which started on 2026-09-29; while it is short, the response says how many days it has. Other parameters are unchanged.

## [0.14.0] - 2026-09-30

- On days when the Taiwan Stock Exchange responds slowly (such as the first trading day after a holiday), lookups no longer give up too early: the wait limit goes from 25 to 60 seconds.
- "Is the market open today?" and "When is the next trading day?" now get a direct answer: the market overview includes a trading calendar from the TWSE holiday schedule, naming the holiday when the market is closed.
- The stock snapshot can compare 2 to 5 companies at once: pass `codes` (for example ["2330","2303","2454"]) to get price, P/E, dividend yield, P/B and market cap side by side. The existing `code` usage is unchanged.

## [0.13.0] - 2026-09-28

- The service is now named **Taiwan Market Open Data (Unofficial)**, and the README, homepage and llms.txt state plainly that it is unofficial and not affiliated with, or endorsed by, the Taiwan Stock Exchange or the Taiwan Futures Exchange. The endpoint URL and tool names are unchanged.
- When a page of dataset rows would be too large (for example 200 rows of a very wide table), fewer rows come back with a note on how to get the rest, so the result stays within what an AI assistant can read in one go. Upstream calls now have timeouts and one retry, so a brief upstream hiccup is less likely to fail a query.
- Added a [privacy policy](https://twse-mcp.taux.io/privacy), and corrected the README and homepage, which had said the service does not know what you look up: what you ask and the arguments are not recorded, but Cloudflare keeps per-request connection logs (IP, User-Agent and so on) for 3 days. The homepage footer now lists the contact address dev@taux.io.
- Every tool now has an English title, and each description leads with English (Chinese follows) stating the data source, update frequency and limits, so non-Chinese users and AI clients can tell the tools apart. Tool names and parameters are unchanged.

## [0.12.0] - 2026-09-28

- After a long weekend or typhoon day, the data date is older than the previous weekday. The stock, ETF, futures, market overview and live quote tools now say which days in between the market was closed (for example "2026-09-25 (Fri) Mid-Autumn Festival"), so the AI no longer reports a holiday as missing data; if the holiday table can't be fetched, they say it can't be confirmed rather than claiming there was no holiday.

## [0.11.0] - 2026-09-27

- **Tools renamed** (only matters if you hard-coded tool names; nothing to do if you use it from claude.ai or ChatGPT):
  dataset search, describe and fetch → `dataset.search`, `dataset.describe`, `dataset.get`;
  stock, ETF, futures contract and market overview → `snapshot.stock`, `snapshot.etf`, `snapshot.futures`, `snapshot.market`;
  live quote and code lookup → `quote.realtime`, `quote.lookup`. They used to be named like `twse_stock_snapshot`.
  Claude Code allowlists become `mcp__twse__snapshot_stock` (dots turn into underscores), or just use `mcp__twse__*`.

## [0.10.2] - 2026-09-27

- The dataset search, describe and fetch tools now also return structured data, so all 9 tools do; an unknown dataset or field name is now flagged as an error (the list of available fields is still included).

## [0.10.1] - 2026-09-27

- Fixed stock snapshots that could be cancelled, or leave the service stuck, when several queries arrived at the same time.

## [0.10.0] - 2026-09-27

- New **ESG disclosures** in the stock snapshot: 21 topics such as greenhouse gases, energy, water, waste, the board, workforce and information security, up to 6 per call. Figures are annual filings (currently the 114 / 2025 report year); about half the topics are industry-specific; a company missing from a topic, or an N/A value, is reported as such, never as zero.
- New **events calendar** in the market overview: ask "which stocks go ex-dividend this week" or "who is under disposition" and get ex-dividend dates and shareholders' meetings in the next two weeks, today's attention-stock notices, and stocks under or about to enter disposition (listed companies only).

## [0.9.0] - 2026-09-26

- New **futures contract snapshot** (the 9th tool): one futures contract's open, high, low, close, settlement and
  open interest for each month (regular and after-hours sessions), plus institutional and large-trader positions and the
  final settlement price. Takes codes (TX, MTX, TMF, CDF) or everyday names (台指期, 小台, 微台, 台積電期貨); when a
  name matches more than one contract it asks you to pick first.
- New margin option on the stock snapshot: margin and short buying, selling, balances and daily change, utilisation,
  short-to-margin ratio, suspension or allocation flags, and today's shares available to borrow and sell short
  (the last one works for OTC stocks too).
- The stock snapshot now includes **dividends for each period over the past year**: cash and stock dividend per share,
  and whether the board or the shareholders' meeting has approved it, with dates.
- The homepage has a copy icon next to the endpoint and install commands; one click copies them.
  Long commands wrap instead of hiding under the icon.
- Homepage examples now cover financials, governance, the market overview and looking up a code by name.

## [0.8.0] - 2026-09-26

- The stock snapshot, ETF snapshot, market overview, name lookup and realtime quote tools now also return
  structured data (`structuredContent`), so clients that support it can read fields directly. Answers are unchanged.
- Fixed the pre-tax income check in financials: 39 general-industry companies had a valid pre-tax figure
  dropped by mistake; it now shows correctly.
- Two tool descriptions were reworded so questions like "book value per share" or "how many stocks rose today"
  reach the right tool more reliably.

## [0.7.0] - 2026-09-26

- **OpenAI Codex CLI works again**, along with other programs on the older MCP protocol.
  Support was dropped in 0.5.0, which locked Codex users out; this restores it.
- JSON-RPC batch requests are now always rejected (the MCP spec removed batching; current clients don't send it).

## [0.6.2] - 2026-09-26

- The market overview now counts advancers, decliners and unchanged stocks itself from daily trading data.
  The exchange's official advance/decline table has not been updated since 2026-06-05; before this,
  the overview could only attach a warning.

## [0.6.1] - 2026-09-26

- Fixed futures data sometimes failing to load: some TAIFEX endpoints switch between JSON and CSV,
  and both are now read. The large-trader section of the market overview works again.

## [0.6.0] - 2026-09-26

- Two new options on the stock snapshot:
  - **Financials**: the latest quarter's income statement and balance sheet highlights, with gross, operating
    and net margins and the debt ratio.
  - **Governance**: whether the chair is also CEO, director share pledge ratio, and FSC penalties.
- New **market overview**: TAIEX, turnover, advancers/decliners, the ten most-traded stocks, and on the futures
  side institutional open interest, the put/call ratio and large traders in TAIEX futures.
- Realtime quotes now include the best bid/ask and the day's limit-up and limit-down prices. When nothing has
  traded at that moment, the bid/ask answers "what is it trading at now".
- Fixed two TAIFEX endpoints that stopped loading after switching to CSV.

## [0.5.1] - 2026-09-26

- Realtime quotes carry the **trading date**, so the AI no longer mistakes Friday's quote for today's.
- Realtime quotes explain their units: prices in NTD, volume in lots (1 lot = 1,000 shares), and "-" means
  no trade at that moment, not zero.

## [0.5.0] - 2026-09-26

- Only the latest MCP protocol (2026-07-28) was served. **This locked out Codex CLI; restored in 0.7.0.**

## [0.4.0] - 2026-09-26

- New **stock snapshot**: company profile, the day's trading, P/E, dividend yield and P/B in one call.
- New **name lookup**: find a stock code from a name such as 台積電 or 隴華.
- Smarter dataset search: 臺/台 and full-width/half-width characters now match.
- Added 132 datasets from the **Taiwan Futures Exchange**, taking the total from 143 to 275.
- Three shortcuts: find a dataset, ETF overview, futures quote (slash commands or the "+" menu in Claude).
- Official homepage: <https://twse-mcp.taux.io/en> (English) and `/` (Chinese).
- Fixed three bugs where an answer looked fine but was wrong.

## [0.3.0] - 2026-08-09

- First public release: a hosted MCP service, nothing to install; paste `https://twse-mcp.taux.io/mcp` and go.
- Search, describe and fetch 143 public TWSE datasets, plus an ETF snapshot and realtime quotes.
- Serves both the new and the older MCP protocol.
- Listed on the official MCP Registry.
- README in Traditional Chinese, English, Simplified Chinese, Japanese and Korean.

[0.15.0]: https://github.com/taux-io/twse-mcp/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/taux-io/twse-mcp/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/taux-io/twse-mcp/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/taux-io/twse-mcp/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/taux-io/twse-mcp/compare/v0.10.2...v0.11.0
[0.10.2]: https://github.com/taux-io/twse-mcp/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/taux-io/twse-mcp/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/taux-io/twse-mcp/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/taux-io/twse-mcp/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/taux-io/twse-mcp/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/taux-io/twse-mcp/compare/v0.6.2...v0.7.0
[0.6.2]: https://github.com/taux-io/twse-mcp/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/taux-io/twse-mcp/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/taux-io/twse-mcp/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/taux-io/twse-mcp/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/taux-io/twse-mcp/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/taux-io/twse-mcp/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/taux-io/twse-mcp/releases/tag/v0.3.0
