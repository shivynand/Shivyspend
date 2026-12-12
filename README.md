# Shivyspend

Gotta track my balance in real time innit.

A home-screen app for money in, money out, and what's left. Apple Pay taps log
themselves, FPS takes two taps, and the balance can't drift because it's always
worked out from the transactions and checked against the bank.

**How it fits together**

```
 Wallet tap ──► Shortcut (runs silently) ──┐
 "Log FPS" Shortcut / Back Tap ────────────┼──► Supabase database ◄──► Shivyspend app
 + Add in the app (works offline too) ─────┘     (your own, free)        (home screen)
```

- **Nothing is lost.** Everything is stored in one database. The app keeps a copy on your
  phone, so it opens with no signal. Changes made offline are queued and sent when you're
  back online.
- **Payments get in even with the app closed.** The Wallet Shortcut sends each tap straight
  to the database, without opening anything. If the automation fires twice, the payment
  is only logged once.
- **The balance stays right.** It's always the sum of your transactions. Tap the balance
  to check it against your bank app. If there's a gap, add the missed payment or just
  correct it.
- **Categories learn.** Pick Food for Starbucks once, and every Starbucks payment after
  that is filed as Food automatically.

---

## Setup

About 15 minutes, once.

### 1. Database (Supabase, free)

1. Go to [supabase.com](https://supabase.com), sign up, then **New project**. Pick the
   Singapore region; it's closest to HK. Any password is fine; you won't need it here.
2. When it's ready, open **SQL Editor**, then **New query**. Paste in all of
   [`supabase/schema.sql`](supabase/schema.sql) and press **Run**.
3. The result at the bottom shows **your_secret_key**. **Copy it somewhere safe** (a
   locked note). It's shown only this once.
   *(Lost it? Run `select shivyspend.new_secret();` for a new one. You'll then need
   to update the app and your Shortcuts.)*
4. Go to **Project Settings → API Keys**. You need:
   - the **Project URL** (`https://xxxx.supabase.co`, also shown on the project home page)
   - the **Publishable key** (`sb_publishable_…`)

The publishable key is designed to be public. Your data is protected by the secret key:
the database refuses every request that doesn't include it.

### 2. Put the app on your phone

1. GitHub repo → **Settings → Pages** → Source: *Deploy from a branch*, branch `main`,
   folder `/ (root)` → Save. A minute later the app is live at
   `https://shivynand.github.io/Shivyspend/`.
2. On your iPhone, open that link **in Safari**, tap **Share → Add to Home Screen**.
3. Open **Shivyspend from the home screen icon** (not from Safari: they keep separate
   storage). Paste the URL, the publishable key and the secret key, then tap **Connect**.
4. It asks for your starting balance. Type what your bank app shows.

### 3. iPhone Shortcuts

In the app, **⚙︎ Settings** has copy buttons for every value below.

#### a) Apple Pay → logged automatically

Shortcuts app → **Automation → + → Wallet** (Transaction). Choose your cards, then choose
**Run Immediately** and turn **Notify When Run** off. Add these actions:

1. **Get Contents of URL**
   - URL: the **Log URL** from Settings (`https://xxxx.supabase.co/rest/v1/rpc/ss_log`)
   - Method: **POST**
   - Headers: `apikey` = your publishable key, and `Content-Type` = `application/json`
   - Request Body: **JSON**, with these Text fields:

     | key        | value                                          |
     |------------|------------------------------------------------|
     | `key`      | your secret key                                |
     | `amount`   | *Shortcut Input → Amount*                      |
     | `merchant` | *Shortcut Input → Merchant*                    |
     | `note`     | *Shortcut Input → Card or Pass* (optional)     |

2. **Get Dictionary Value** → `message` from *Contents of URL*
3. **Show Notification** → *Dictionary Value*

Now each tap gives you a notification like **"HK$48.00 at Café de Coral · HK$1,197.80 left"**.

> Using an old-style key that starts with `eyJ…` instead of `sb_publishable_…`? Also add
> the header `Authorization` = `Bearer <that key>`.

#### b) "Log FPS": two taps, no app

New shortcut (not an automation):

1. **Choose from List**: items `Money in` and `Money out`
2. **Ask for Input**: Number, "How much?"
3. **Ask for Input**: Text, "Who?"
4. **Get Contents of URL**: same as above, JSON body:
   `key` = secret key, `kind` = *Chosen Item*, `amount` = *Provided Input* (the number),
   `merchant` = *Provided Input* (the name), `method` = `fps`
5. **Get Dictionary Value** `message` → **Show Notification**

Put it on your home screen, or set **Settings → Accessibility → Touch → Back Tap → Double
Tap**, or use the Action Button. (The **＋ Add** button in the app does the same thing,
with categories and recent names.)

#### c) "What have I got left?"

A shortcut that POSTs `{"key": "<secret>"}` to the **Balance URL** (`…/rpc/ss_balance`),
then shows `message`. Run it with Siri: *"Hey Siri, Shivyspend balance"*.

### 4. Bring over the old data (optional)

The old version kept its log inside Scriptable (Files → iCloud Drive → Scriptable).
Copy the file's text, then in the app go to **⚙︎ → Bring over the old Shivyspend log**,
paste it and tap **Import**. Subscriptions come across too. Anything already imported is
skipped.

---

## Using it

- **Balance**: tap it to check against your bank. It turns amber when you haven't checked
  for two weeks.
- **🏷️ N payments need a category**: tap to sort them one at a time. A dashed outline
  marks the app's guess.
- **Month chips**: switch months. Tap a category to show only those transactions.
- **Tap any transaction** to edit or delete it. Delete can be undone.
- **Subscriptions tab**: monthly and yearly totals, and what renews next. It also suggests
  subscriptions it spots in your spending.
- The coloured dot at the top shows sync status: green synced, blue saving, amber
  offline with changes waiting, red needs attention (tap it to retry).

## API

Every function takes `key` (your secret key). POST JSON to `<project>/rest/v1/rpc/<name>` with the `apikey` header.

| function       | what it does                                                                        |
|----------------|-------------------------------------------------------------------------------------|
| `ss_log`       | log money in/out: `amount` (text like `"HK$48.00"` is fine), `merchant`, `kind` (`out`/`in`), `method`, `category`, `note`, `occurred_at`, `id` |
| `ss_balance`   | balance and spent this month, plus a ready-made `message`                           |
| `ss_sync`      | everything (the app uses this)                                                      |
| `ss_update`    | edit a transaction (`id`, `patch`); picking a category teaches it for that merchant |
| `ss_delete`    | delete a transaction                                                                |
| `ss_reconcile` | `actual`: your real balance; records the difference as a correction                 |
| `ss_sub_save` / `ss_sub_delete` | subscriptions                                                      |
| `ss_import`    | bulk import                                                                         |

## Development

No build step: plain HTML, CSS and JS modules. To run the full stack locally
(Postgres 16 and [PostgREST](https://postgrest.org), which is what Supabase runs):

```sh
psql -f dev/supabase-roles.sql      # the roles a Supabase project already has
psql -f supabase/schema.sql         # prints a secret key
postgrest pgrst.conf                # db-schemas=public, db-anon-role=anon, port 3001
node dev/server.mjs                 # app on http://localhost:8080, /rest/v1 → PostgREST
node dev/e2e.cjs <secret-key>       # end-to-end test on an emulated iPhone (Playwright)
```

The previous version (Scriptable + data in the URL) is kept in [`legacy/`](legacy/).
