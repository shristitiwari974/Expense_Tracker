# Demo script (about 5 minutes)

**Before you start**
- The backend is running (see the README) with `MONGODB_URI` and `NVIDIA_API_KEY` set in `backend/.env`.
- The app is open on a phone or emulator and signed in to a fresh test account.
- The Home tab shows **₹0** for this month.

| # | Do | Say / type in **Ask AI** | What the audience should see |
|---|---|---|---|
| 1 | Open the **Ask AI** tab. | `I spent 500 on groceries today.` | A **SAVED TO YOUR LEDGER** card: Groceries, ₹500.00, today. The entry is saved only after the backend confirms it. |
| 1b | Follow-up, same chat | `Also add 200 for snacks.` | A second saved card. The assistant used the conversation for context. |
| 2 | Ask monthly spending | `How much did I spend this month?` | A **THIS MONTH** card: ₹700.00 spent, broken down by category. The total is computed by MongoDB, not by the model. |
| 3 | Search | `Show my biggest expenses.` | A list card with the two entries, largest first. |
| 4 | Update | `Change the snacks expense to 150.` | An **UPDATED** card: "Was ₹200.00". In the app, open the entry → **Show change history**. It reads "Edited … by AI assistant (for you)". |
| 4b | (Optional) ambiguity | Add two "Lunch" entries, then `Change my lunch to 350.` | **WHICH ONE SHOULD I UPDATE?** with both entries. Nothing changes until you tap one. |
| 5 | Delete with confirmation | `Delete my last expense.` | A **DELETE THIS ENTRY?** card. Point out that the Activity tab still shows the entry. Tap **Delete**. The card changes to "…was removed from your ledger." |
| 6 | Dashboard | Open the **Home** tab. | This month now shows the updated total (₹500 after deleting the ₹150 snacks). The figures match the AI's answers because both read the same ledger. |

**Things worth pointing out**
- The AI never writes to the database itself. It can only call five approved tools, which run the same validated services as the app's own forms. See [ai-assistant.md](ai-assistant.md).
- Amounts are integer paise end to end (₹250.50 is stored as 25050).
- **Retrying is safe:** turn on airplane mode, send a message, turn airplane mode off, then tap **Retry**. The message is sent with the same idempotency key, so it is never saved twice.
- **Deleting needs a tap:** the model can only propose a deletion.

**If something goes wrong on stage**
- "The AI assistant is busy" or "Couldn't reach the AI service": NVIDIA's free endpoint is rate-limited. Wait a few seconds and resend. Nothing is saved when this happens.
- `503 ai_unavailable`: `NVIDIA_API_KEY` is missing or wrong in `backend/.env`.
