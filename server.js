// server.js
// 1) Receives new orders from an online store (POST /orders)
// 2) Sends the customer a WhatsApp message with "Confirm / Cancel" buttons
// 3) Saves the customer's answer (confirmed / cancelled)
// 4) Answers customer questions on WhatsApp with Claude AI (Darija, Arabic, French)

import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";

// ---------- Settings (read from the .env file) ----------
const {
  WHATSAPP_TOKEN,
  PHONE_NUMBER_ID,
  APP_SECRET,
  VERIFY_TOKEN,
  ORDERS_SECRET,
  GRAPH_VERSION = "v23.0",
  TEMPLATE_NAME = "order_confirmation",
  TEMPLATE_LANG = "ar",
  PORT = 3000,
} = process.env;

for (const name of ["WHATSAPP_TOKEN", "PHONE_NUMBER_ID", "APP_SECRET", "VERIFY_TOKEN", "ORDERS_SECRET"]) {
  if (!process.env[name]) {
    console.error(`Missing ${name} in your .env file`);
    process.exit(1);
  }
}

const SHOP_INFO = fs.readFileSync("./shop-info.txt", "utf8");
// The real prices. The customer form only sends a product id: never trust a price from a browser.
const PRODUCTS = JSON.parse(fs.readFileSync("./products.json", "utf8"));
const SYSTEM_PROMPT = `You are the WhatsApp sales assistant of an Algerian online shop.
Rules:
- Reply in the same language as the customer: Algerian Darija (Arabic or Latin letters), Arabic, or French.
- Keep replies short (1 to 3 sentences), friendly, WhatsApp style.
- Use ONLY the shop information below. Never invent prices, products or delivery times.
- If you don't know, say that a team member will answer soon.
- If the customer wants to order, ask for: full name, wilaya, commune, phone number.

SHOP INFORMATION:
${SHOP_INFO}`;

// ---------- Orders storage (a simple JSON file) ----------
const ORDERS_FILE = "./orders.json";

function loadOrders() {
  if (!fs.existsSync(ORDERS_FILE)) return [];
  return JSON.parse(fs.readFileSync(ORDERS_FILE, "utf8"));
}

function saveOrders(orders) {
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2));
}

// "0555 12 34 56" -> "213555123456" (the format WhatsApp needs)
function toInternational(phone) {
  let p = String(phone).replace(/\D/g, "");
  if (p.startsWith("00")) p = p.slice(2);
  if (p.startsWith("0")) p = "213" + p.slice(1);
  return p;
}

// Save a new order, then send the WhatsApp confirmation (used by the store AND the customer form)
async function createOrder({ name, phone, product, price, wilaya, address }) {
  const order = {
    id: Date.now().toString(),
    name,
    phone: toInternational(phone),
    product,
    price,
    wilaya,
    address: address || "",
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  const orders = loadOrders();
  orders.push(order);
  saveOrders(orders);

  const whatsapp = await sendConfirmationTemplate(order);
  return { order, whatsapp };
}

// Anti-spam: remembers when each "key" (an IP or a phone) sent an order.
// tooMany("phone:213555123456", 2, ONE_HOUR) -> true if more than 2 in the last hour
const ONE_HOUR = 60 * 60 * 1000;
const attempts = new Map();
function tooMany(key, limit, windowMs) {
  const now = Date.now();
  const recent = (attempts.get(key) || []).filter((time) => now - time < windowMs);
  recent.push(now);
  attempts.set(key, recent);
  return recent.length > limit;
}

// true if value is text with a length between min and max
function isText(value, min, max) {
  return typeof value === "string" && value.trim().length >= min && value.trim().length <= max;
}

function latestOrderOf(phone, status) {
  return loadOrders()
    .filter((o) => o.phone === phone && (!status || o.status === status))
    .at(-1);
}

// ---------- WhatsApp helpers ----------
async function sendWhatsApp(payload) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
  });
  const data = await res.json();
  if (!res.ok) console.error("WhatsApp error:", JSON.stringify(data));
  else console.log(`📤 Sent to ${payload.to}`);
  return data;
}

function sendText(to, body) {
  return sendWhatsApp({ to, type: "text", text: { body } });
}

// Template = pre-approved message. Needed to write first to a customer.
function sendConfirmationTemplate(order) {
  return sendWhatsApp({
    to: order.phone,
    type: "template",
    template: {
      name: TEMPLATE_NAME,
      language: { code: TEMPLATE_LANG },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: order.name },          // {{1}}
            { type: "text", text: order.product },       // {{2}}
            { type: "text", text: String(order.price) }, // {{3}}
            { type: "text", text: order.wilaya },        // {{4}}
          ],
        },
      ],
    },
  });
}

// Check that a webhook really comes from Meta (not from a hacker)
function isFromMeta(req) {
  const signature = req.get("x-hub-signature-256") || "";
  const expected =
    "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(req.rawBody).digest("hex");
  return (
    signature.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  );
}

// ---------- FREE test mode (no Claude key) ----------
// A real key starts with "sk-ant-". Without one, we answer with simple keyword rules.
const AI_ENABLED = (process.env.ANTHROPIC_API_KEY || "").startsWith("sk-ant-");

function freeReply(text) {
  const t = text.toLowerCase();
  if (/livraison|livrer|توصيل|ليفريزون|delivery/.test(t)) {
    return "🚚 التوصيل لكل 58 ولاية خلال 24-72 ساعة. العاصمة 400 دج، الولايات الأخرى 600-900 دج.";
  }
  if (/prix|chhal|ch7al|بشحال|سعر|ثمن/.test(t)) {
    // Prices come from products.json, so you only change them in one place
    const list = PRODUCTS.map((p) => `${p.name}: ${p.price} دج`).join(" — ");
    return `💰 ${list}. الدفع عند الاستلام.`;
  }
  if (/salam|slm|bonjour|سلام|مرحبا/.test(t)) {
    return "وعليكم السلام 👋 كيفاش نقدر نعاونك؟ اسألني على الأسعار أو التوصيل.";
  }
  return "شكرا على رسالتك! سيتواصل معك فريقنا قريبا 🙏";
}

// ---------- Claude AI ----------
const claude = new Anthropic(); // reads ANTHROPIC_API_KEY from .env
const histories = new Map(); // phone -> last messages of the conversation

async function askAI(phone, text) {
  if (!AI_ENABLED) return freeReply(text); // free mode: no AI, no cost

  const history = histories.get(phone) || [];
  history.push({ role: "user", content: text });

  const order = latestOrderOf(phone);
  const system = order
    ? `${SYSTEM_PROMPT}\n\nThis customer's latest order: ${JSON.stringify(order)}`
    : SYSTEM_PROMPT;

  const response = await claude.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "low" }, // short chat replies: low effort is enough
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // if the model declines, another model answers
    system,
    messages: history,
  });

  if (response.stop_reason === "refusal") {
    history.pop(); // forget the refused message
    return "عذرا، سيتواصل معك أحد أعضاء فريقنا قريبا 🙏";
  }

  const reply =
    response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim() || "شكرا! سيتواصل معك فريقنا قريبا.";

  history.push({ role: "assistant", content: reply });
  // Keep only the last 20 messages (10 questions + 10 answers) to save money
  if (history.length > 20) history.splice(0, history.length - 20);
  histories.set(phone, history);
  return reply;
}

// ---------- What to do with each incoming WhatsApp message ----------
async function handleConfirmation(phone, buttonText) {
  const order = latestOrderOf(phone, "pending");
  if (!order) return sendText(phone, "لا يوجد طلب في انتظار التأكيد.");

  const confirmed = /تأكيد|confirm|oui|نعم/i.test(buttonText);
  const orders = loadOrders();
  const saved = orders.find((o) => o.id === order.id);
  saved.status = confirmed ? "confirmed" : "cancelled";
  saved.answeredAt = new Date().toISOString();
  saveOrders(orders);

  console.log(`Order ${order.id} -> ${saved.status}`);
  return sendText(
    phone,
    confirmed
      ? "✅ تم تأكيد طلبك! سيصلك خلال 24-72 ساعة. الدفع عند الاستلام."
      : "❌ تم إلغاء طلبك. إذا غيرت رأيك راسلنا هنا."
  );
}

async function handleMessage(msg) {
  const from = msg.from;
  // Button clicked in the template (type "button") or in an interactive message
  const buttonText = msg.button?.text || msg.interactive?.button_reply?.title;

  if (buttonText) return handleConfirmation(from, buttonText);
  if (msg.type === "text") return sendText(from, await askAI(from, msg.text.body));
  return sendText(from, "شكرا! من فضلك اكتب سؤالك في رسالة نصية ✍️");
}

// ---------- Web server ----------
const app = express();
app.use(express.json({ verify: (req, _res, buf) => (req.rawBody = buf) }));
app.use(express.static("public")); // serves files from the "public" folder (e.g. /test.html)

app.get("/", (_req, res) => res.send("Server is running ✅"));

// A) The store sends a new order here
app.post("/orders", async (req, res) => {
  if (req.get("x-orders-secret") !== ORDERS_SECRET) return res.status(401).json({ error: "wrong secret" });

  const { name, phone, product, price, wilaya, address } = req.body;
  if (!name || !phone || !product || !price || !wilaya) {
    return res.status(400).json({ error: "name, phone, product, price and wilaya are required" });
  }

  const { order, whatsapp } = await createOrder({ name, phone, product, price, wilaya, address });
  res.json({ ok: !whatsapp.error, order, whatsapp });
});

// A2) The customer order page (public/order.html) asks for the product list
app.get("/products", (_req, res) => res.json(PRODUCTS));

// A3) The customer order page sends an order here. No secret, so we protect it in other ways.
app.post("/form-order", async (req, res) => {
  const { name, phone, productId, wilaya, address, website } = req.body || {};
  const fail = (status, error) => res.status(status).json({ ok: false, error });

  // 1. Trap: "website" is a hidden box. Humans don't see it, robots fill it.
  if (website) return res.json({ ok: true }); // pretend it worked, save nothing

  // 2. Max 5 orders per hour from the same internet address
  //    (behind cloudflared, the real address is in the "cf-connecting-ip" header)
  const ip = req.get("cf-connecting-ip") || req.ip;
  if (tooMany("ip:" + ip, 5, ONE_HOUR)) return fail(429, "محاولات كثيرة، حاول بعد ساعة.");

  // 3. Check every field
  const product = PRODUCTS.find((p) => p.id === productId);
  const cleanPhone = toInternational(phone || "");
  if (!isText(name, 2, 60)) return fail(400, "اكتب اسمك الكامل.");
  if (!/^213[567]\d{8}$/.test(cleanPhone)) return fail(400, "رقم الهاتف غير صحيح (مثال: 0555123456).");
  if (!product) return fail(400, "اختر منتجا.");
  if (!isText(wilaya, 2, 40)) return fail(400, "اكتب الولاية.");
  if (address && !isText(address, 0, 200)) return fail(400, "العنوان طويل جدا.");

  // 4. Max 2 orders per hour to the same phone (so nobody can spam someone else's WhatsApp)
  if (tooMany("phone:" + cleanPhone, 2, ONE_HOUR)) return fail(429, "لديك طلب جديد بالفعل، تحقق من واتساب.");

  // 5. Save + send WhatsApp. The price comes from products.json, not from the customer.
  try {
    const { order, whatsapp } = await createOrder({
      name: name.trim(),
      phone: cleanPhone,
      product: product.name,
      price: product.price,
      wilaya: wilaya.trim(),
      address: (address || "").trim(),
    });
    console.log(`🛒 Form order ${order.id} from ${order.phone}`);
    // Even if WhatsApp failed, the order is saved: the seller can call the customer.
    res.json({ ok: true, whatsappSent: !whatsapp.error });
  } catch (err) {
    console.error("Form order error:", err);
    fail(500, "خطأ في الخادم، حاول مرة أخرى.");
  }
});

// B) The seller looks at all orders
app.get("/orders", (req, res) => {
  if (req.get("x-orders-secret") !== ORDERS_SECRET) return res.status(401).json({ error: "wrong secret" });
  res.json(loadOrders());
});

// C) Meta checks your webhook once (when you click "Verify and save")
app.get("/webhook", (req, res) => {
  if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === VERIFY_TOKEN) {
    return res.send(req.query["hub.challenge"]);
  }
  res.sendStatus(403);
});

// D) Meta sends every customer message here
const seenMessages = new Set(); // Meta can send the same message twice
app.post("/webhook", async (req, res) => {
  if (!isFromMeta(req)) {
    console.error("⛔ Webhook rejected: bad signature. Check APP_SECRET in .env");
    return res.sendStatus(401);
  }
  res.sendStatus(200); // answer Meta fast, then do the work

  const msg = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
  if (!msg || seenMessages.has(msg.id)) return; // e.g. "delivered/read" updates
  seenMessages.add(msg.id);
  console.log(`📩 Message from ${msg.from}: ${msg.text?.body || msg.button?.text || msg.type}`);

  try {
    await handleMessage(msg);
  } catch (err) {
    console.error("Error handling message:", err);
  }
});

app.listen(PORT, (err) => {
  // Express 5 gives us the error here (for example: port 3000 already used)
  if (err) {
    console.error(`Cannot start the server: ${err.message}`);
    process.exit(1);
  }
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(AI_ENABLED ? "AI mode: Claude ✅" : "FREE test mode: keyword replies (no Claude key)");
});
