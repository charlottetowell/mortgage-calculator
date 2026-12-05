# 🏠 Mortgage Planner 💸

A static, mobile-first mortgage planner for two people buying together with offset accounts. Hosted on GitHub Pages; no build step, no backend.

https://charlottetowell.github.io/mortgage-calculator/

![Screenshot of Web Page](screenshot.png)

## Views

- **Setup**: purchase price, stamp duty and costs, each person's cash contribution (loan amount and LVR are worked out from these), loan terms, joint and individual offsets with their own deposit frequencies, and how joint costs are split.
- **Overview**: headline numbers, loan vs offset balance with the interest-free point marked, offset balances by account, interest vs principal per year, and a year-by-year table.
- **Payoff**: what to do at the interest-free point. Keep the offset and pay the minimum, or pay the loan out from the offset.
- **Rates**: build a rate path (presets or custom steps), choose whether repayments can fall when rates do, and run a +1/+2/+3% stress test.
- **Invest**: compare offset-first, pausing investing for N years, and investing from day one, with net position over time.

## Saving models

Models are saved by name in the browser's `localStorage`. Use the model menu in the header to save, load, rename and delete them. **Export/Import (.json)** moves them between devices. **Copy share link** puts a model's numbers in the URL hash. Nothing is sent to a server.

## How the maths works (`js/engine.js`)

- Interest accrues daily on `loan − total offsets` at `rate / 365` and is charged monthly on the settlement anniversary.
- The minimum repayment is standard monthly P&I. Weekly and fortnightly are `monthly × 12 / 52` and `× 12 / 26`, or `÷ 4` and `÷ 2` if your lender uses "accelerated" repayments.
- When the rate changes, the repayment is recalculated on the current balance over the remaining term. You can choose to never let it fall.
- Once the loan is fully covered by offsets (or paid off), new savings can be redirected to investments.

Run the engine tests with `node tests/engine.test.js`.
