# Setup prompt

Open this folder in Claude Code, Codex or Cursor on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up this coupon service in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Show me my Catalyst projects and ask which one to use. Do not pick one yourself. Run catalyst init for it and keep the existing catalyst.json.
3. Create the six tables exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that every column marked "Yes" is unique, and that App User has no permissions on these tables.
4. Copy functions/coupons_api/catalyst-config.example.json to catalyst-config.json in the same folder. Ask me for the time zone of my shop. I will enter the API key myself. Do not ask me to paste it into this chat, and do not commit this file.
5. Run npm run setup and npm test. Stop if a test fails.
6. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:coupons_api
7. Help me create a test campaign with one code, check it, redeem it, redeem it for a second order (this must be refused), undo it, and download the report.
8. Show me where my shop's server should call check, redeem and undo, and what to send as customer. Explain what the limit on tries does not stop.
```
