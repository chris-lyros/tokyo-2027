# Tokyo 2027 price tracker

Four mates from Melbourne are heading to MagicCon Tokyo: 14 to 16 May 2027, Makuhari Messe, Chiba. This repo checks flight and hotel prices once a day, so nobody has to refresh Google Flights at 2 am.

**The site:** the link in the About box at the top right of this page. Best on a phone.

**Latest prices:** the [data branch README](../../blob/data/README.md), rewritten by every check.

## Status

Live since 5 December 2026. Version 1: view only, no logins.

- Each player can add `?p=1` to `?p=4` to the end of the site link to put their nickname on the page. Settings stay in that phone's browser only: there are no logins and nothing is shared.
- Tap any flight price to open that search on Google Flights; each hotel links to its review page.
- A hotel shows "No price found" until booking sites list rates for May 2027.

## What the site shows

- A countdown to the doors opening (10 am Friday 14 May 2027, Tokyo time).
- Flights from Melbourne to Tokyo (Narita or Haneda), economy return. For each tracked date pair:
  - the cheapest fare;
  - a price trend since tracking started;
  - the lowest price seen and the change since the last check;
  - a price-drop flag;
  - a buy-or-wait meter (banter, not advice).
- Hotels: a shortlist of six, three near the venue and three near Tokyo Station, with the nightly price trend and the cost each when two twin rooms are split four ways.
- Each player picks their slot (Player 1 to 4) and sets their own price lines and travel days. Those settings stay on their own phone.
- When prices were last checked, where they came from, and how much of the free search quota is used this month.

## How the check runs

The workflow [`.github/workflows/prices.yml`](.github/workflows/prices.yml) usually runs once a day. It is scheduled for 15:17 UTC (2:17 am Melbourne time during daylight saving, 1:17 am after it ends), but GitHub often starts scheduled runs hours late, so the time varies.

1. The check job runs [`scripts/check-prices.mjs`](scripts/check-prices.mjs):
   - every second day, twelve flight searches: out Monday 10 to Thursday 13 May, home Monday 17 to Wednesday 19 May (a manual run always includes them);
   - every day, six hotel lookups.
2. It adds one row to `history.json` on the `data` branch. It never commits to `main`.
3. The deploy job builds the site from `main` plus the data branch ([`scripts/build-site.mjs`](scripts/build-site.mjs)) and publishes it to GitHub Pages.

The flight source's key lives only in this repository's Actions secrets. It never reaches the code, the data or the site.

Trip settings (dates, hotels, player slots) live in [`config/trip.json`](config/trip.json).

## Quota

The flight source's free plan allows 250 searches a month. Twelve searches every second day is at most 192 a month (77%).

The check reads the month's usage and stops flight searches at 200 (80%). The site then says flight checks are paused until the 1st. Hotel lookups use a separate free source that needs no key.

## Pause it or tear it down

- **Pause:** the Actions tab, "Price check", the "..." menu, then "Disable workflow". Turn it back on the same way.
- **If the site says "the price bot is asleep":** GitHub pauses scheduled workflows in a public repo after 60 days without activity. Re-enable the workflow from the Actions tab.
- **Tear down after the trip:**
  1. Disable the workflow.
  2. Delete the `SERPAPI_API_KEY` secret.
  3. Turn off Pages (Settings, Pages).
  4. Archive or delete the repo.

## Sources and fine print

- Flights: Google Flights results via SerpApi.
- Hotels: Xotelo (TripAdvisor partner rates), per room per night, averaged over the stay.
- Prices are indicative, may be out of date and may not include every fee. Check with the airline or hotel before booking.
- The buy-or-wait meter is banter, not advice.
- Unofficial fan project, not affiliated with or endorsed by the event organisers. No event logos or artwork are used.
