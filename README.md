# WhatsApp Order Bot for Algerian sellers 🇩🇿

## The idea in one sentence
When a customer orders, the program **automatically asks them on WhatsApp to confirm**,
and **answers their questions** for the seller.

## The main parts

```
 ┌──────────┐      ┌──────────────┐      ┌───────────┐      ┌──────────┐
 │  Online  │      │  YOUR SERVER │      │   META    │      │ Customer │
 │  store   │ ───► │  (server.js) │ ───► │ (WhatsApp)│ ───► │  phone   │
 └──────────┘      └──────────────┘      └───────────┘      └──────────┘
                          │  ▲
                          ▼  │
                   ┌──────────────┐
                   │ Claude AI 🤖 │
                   └──────────────┘
```

- **Store:** where the customer orders.
- **Your server:** the "brain" that decides what to do.
- **Meta:** the "post office" that delivers WhatsApp messages.
- **Claude:** writes smart answers to questions.

## Flow 1: Confirming an order ✅

```
1. Customer orders on the store
        │
        ▼
2. Store ──► your server  (POST /orders)
        │    saves the order in orders.json  → status: "pending"
        ▼
3. Your server ──► Meta ──► Customer's WhatsApp:
        "مرحبا Ali 👋 ... هل تؤكد الطلب؟"   [تأكيد ✅] [إلغاء ❌]
        │
        ▼
4. Customer taps a button
        │  
        ▼
5. Meta ──► your server  (POST /webhook)
        │    updates orders.json → "confirmed" or "cancelled"
        ▼

6. Your server ──► Meta ──► Customer: "✅ تم تأكيد طلبك!"
```

## Flow 2: Answering questions 💬

```
1. Customer writes: "chhal livraison l Oran?"
        │
        ▼
2. Meta ──► your server  (POST /webhook)
        │
        ▼
3. Your server ──► Claude (with shop-info.txt)
        │          (or freeReply() in free mode)
        ▼
4. Answer ──► Meta ──► Customer: "🚚 التوصيل ... 600-900 دج"
```

## The files

| File | Role |
|---|---|
| `server.js` | the program (the brain) |
| `.env.example` | the list of settings to fill. Copy it to `.env` |
| `.env` | your secret keys (passwords). **Never share it.** (not on GitHub) |
| `shop-info.txt` | the seller's products, prices, delivery. **Change it for each client.** |
| `orders.json` | the list of orders and their status (created automatically) |
| `products.json` | the products and their **real prices** for the customer form. **Change it for each client.** |
| `public/order.html` | the customer order page → open `/order.html` |
| `public/test.html` | a test page for you (asks for `ORDERS_SECRET`) → open `/test.html` |

## The 6 "doors" of the server

| Door | Who knocks | Why |
|---|---|---|
| `POST /orders` | the store | "here is a new order" |
| `GET /orders` | the seller | "show me all orders" |
| `GET /products` | the customer page | "which products can I show?" |
| `POST /form-order` | the customer page | "a customer ordered" (no secret, but anti-spam limits) |
| `GET /webhook` | Meta (once) | "is this server really yours?" |
| `POST /webhook` | Meta | "a customer sent a message" |

## The template variables

The message template `order_confirmation` has 4 blanks. The code fills them **in order**:

| Variable | What it is | Example |
|---|---|---|
| `{{1}}` | customer name | Ali |
| `{{2}}` | product | Montre X8 |
| `{{3}}` | price (DA) | 4500 |
| `{{4}}` | wilaya | Oran |

Template body (category **Utility**, language **Arabic**, variable type **Number**):
```
مرحبا {{1}} 👋 شكرا على طلبك: {{2}} بسعر {{3}} دج، التوصيل إلى {{4}}. هل تؤكد الطلب؟
```
Buttons: 2 × **Quick reply**: `تأكيد ✅` and `إلغاء ❌`.
Header (optional): `تأكيد طلبك` (no variables, no emojis).

## Free mode vs AI mode

- **Free mode:** no Claude key in `.env`. The bot answers with keyword rules (`freeReply` in `server.js`).

- **AI mode:** put a real key (`sk-ant-...`) in `ANTHROPIC_API_KEY`, then restart. The log shows `AI mode: Claude ✅`.

## Installation (first time only)

Requirements: [Node.js](https://nodejs.org) 20.6 or newer, and a Meta developer account.

```bash
git clone <this-repo-url>
cd ia-order-whatsapp
npm install
cp .env.example .env   # then open .env and fill in your keys
```

Meta setup checklist:
1. Create a **Business** app on developers.facebook.com and add **WhatsApp**.
2. Copy the token, the phone number ID and the app secret into `.env`.
3. Add your phone as a test recipient (**Try it out → To → Manage phone number list**).
4. Create the `order_confirmation` template (see above) and wait until it is **Active**.
5. Set the webhook (see below) and subscribe to the **messages** field.
6. Link the WhatsApp account to your app: `POST /{WABA_ID}/subscribed_apps` with your token.

## How to start (every time)

1. Terminal 1: `npm start` (starts the server; `npm run dev` restarts it when you save a file)
2. Terminal 2: `npx cloudflared tunnel --url http://localhost:3000` (makes it public)
3. Copy the new `https://....trycloudflare.com` address into Meta
   → Callback URL = that address + `/webhook`, Verify token = `VERIFY_TOKEN` from `.env`

## Troubleshooting

| Problem | Why | Fix |
|---|---|---|
| Server doesn't see `.env` keys | keys were in `.env.example` | rename the file to `.env` |
| Can't find "API Setup" | Meta changed the menu | it's in **Use cases → Customize → Step 1. Try it out** |
| No "Callback URL" box | hidden in the new menu | open `developers.facebook.com/apps/YOUR_APP_ID/webhooks/` and choose **Whatsapp Business Account** |
| Messages only appear in Meta's "Check test webhooks" | the WhatsApp account was linked only to Meta's test app | link it to your app: `POST /{WABA_ID}/subscribed_apps` with your token |
| Public address stopped working | free cloudflared addresses expire after a few hours | start the tunnel again, paste the new address in Meta |
| Server says "running" but changes don't work | the old server was still using port 3000 | stop the old server, then start again |
| "Variables can't be at the start or end" | a `{{ }}` was first or last in the body | the body must start and end with normal words |
| Access token stops working | the temporary token lasts 24 hours | click **Generate access token** again and update `.env` |
