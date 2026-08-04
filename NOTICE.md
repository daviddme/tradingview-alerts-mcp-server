# Notice

## Not an official TradingView product

This project is **not affiliated with, endorsed by, or sponsored by TradingView**.
TradingView and Pine Script are trademarks of their respective owners.

## Private API

TradingView publishes no public API for alerts. This software drives the same private
endpoints the TradingView web application uses, authenticated with your own logged-in
session. Two consequences:

- **These endpoints can change or disappear without notice.** Nothing here is a stable
  contract, and a TradingView update may break this tool.
- **Using a private API is your decision and your risk.** You are responsible for your
  own compliance with TradingView's Terms of Service.

## Your credentials

This software authenticates using your TradingView session cookies, which grant full
access to your account. They are read from environment variables or a local `auth.json`
and are sent only to TradingView, never anywhere else. Nothing is collected, logged to
disk, or transmitted to the author.

Treat those cookies like a password:

- Never commit `auth.json` (it is gitignored)
- Never paste cookies into a shared or public config, issue or screenshot
- Rotate them by logging out of TradingView, which invalidates the session

## Financial risk

Alerts created by this software can trigger webhooks that place real trades. Deleting an
alert is permanent and cannot be undone. Test with alerts that are not wired to live
capital before automating anything that is.

This software is provided "as is", without warranty of any kind. It is not financial
advice.
