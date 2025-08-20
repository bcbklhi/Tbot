// =============================
// Escrow Express Bot - Updated (robust & debug-friendly)
// =============================
require("dotenv").config();
const { Telegraf, Markup } = require("telegraf");

const BOT_TOKEN = process.env.BOT_TOKEN;
const OWNER_ID = Number(process.env.OWNER_ID);

if (!BOT_TOKEN || !OWNER_ID) {
  console.error("Missing BOT_TOKEN or OWNER_ID in .env");
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// In-memory DB
let allowedGroups = []; // array of chat ids (numbers)
let escrowers = new Map(); // Map<userId (number), username (string|null)>
let stats = {
  users: {}, // keyed by displayName (username without @ or idXXX)
  escrowers: {}, // keyed by displayName
};

// Helpers
function genTradeID() {
  return Math.floor(10000 + Math.random() * 90000);
}
function safeNameFromMention(mention) {
  if (!mention) return null;
  return mention.startsWith("@") ? mention.slice(1) : mention;
}
function ensureNumber(v) {
  return Number(String(v).replace(/[,₹\s]/g, ""));
}
function getTop(listObj) {
  const arr = Object.entries(listObj).map(([u, s]) => ({ user: u, volume: s.volume || 0, deals: s.deals || 0 }));
  arr.sort((a, b) => b.volume - a.volume);
  if (arr.length === 0) return "No data";
  return arr.slice(0, 10).map((x, i) => `${i + 1}. @${x.user} — ₹${x.volume} (${x.deals} deals)`).join("\n");
}
function updateStats(buyerName, sellerName, escrowerName, amount) {
  if (!buyerName || !sellerName || !escrowerName || !amount) return;
  if (!stats.users[buyerName]) stats.users[buyerName] = { volume: 0, deals: 0 };
  if (!stats.users[sellerName]) stats.users[sellerName] = { volume: 0, deals: 0 };
  if (!stats.escrowers[escrowerName]) stats.escrowers[escrowerName] = { volume: 0, deals: 0 };

  stats.users[buyerName].volume += amount;
  stats.users[buyerName].deals++;
  stats.users[sellerName].volume += amount;
  stats.users[sellerName].deals++;
  stats.escrowers[escrowerName].volume += amount;
  stats.escrowers[escrowerName].deals++;
}

// Utility: check group allowed (and inform if not)
function isGroupAllowed(ctx) {
  if (!ctx.chat) return true; // private chats allowed
  const isGroup = String(ctx.chat.type).endsWith("group");
  if (!isGroup) return true;
  if (allowedGroups.includes(ctx.chat.id) || ctx.from.id === OWNER_ID) return true;
  // Not allowed
  ctx.reply("⚠️ Bot is not active in this group. Owner should run /addgrp in this group or use /addgrp <group_id>.");
  console.log(`Blocked activity in group ${ctx.chat.id} by ${ctx.from.id} - group not allowed`);
  return false;
}

// Resolve a username like @name to chat id (if possible)
async function resolveUsernameToId(name) {
  try {
    const chat = await bot.telegram.getChat(name);
    if (chat && chat.id) return { id: chat.id, username: chat.username || null, first_name: chat.first_name || null };
  } catch (e) {
    // ignore error
  }
  return null;
}

// =============================
// OWNER PANEL
// =============================

bot.command("addgrp", (ctx) => {
  // Owner only
  if (ctx.from.id !== OWNER_ID) return ctx.reply("⛔ Only owner can use this command.");
  // If used inside group without param, add current group
  const parts = ctx.message.text.split(" ").filter(Boolean);
  let id = null;
  if (parts.length >= 2) {
    id = Number(parts[1]);
  } else if (ctx.chat && String(ctx.chat.type).endsWith("group")) {
    id = ctx.chat.id;
  }
  if (!id) return ctx.reply("⚠️ Usage: /addgrp <group_id> OR run this command inside the group to add it.");
  if (!allowedGroups.includes(id)) allowedGroups.push(id);
  ctx.reply(`✅ Group ${id} added to allowed list`);
  console.log(`Owner added allowed group ${id}`);
});

bot.command("removegrp", (ctx) => {
  if (ctx.from.id !== OWNER_ID) return ctx.reply("⛔ Only owner can use this command.");
  const parts = ctx.message.text.split(" ").filter(Boolean);
  let id = null;
  if (parts.length >= 2) {
    id = Number(parts[1]);
  } else if (ctx.chat && String(ctx.chat.type).endsWith("group")) {
    id = ctx.chat.id;
  }
  if (!id) return ctx.reply("⚠️ Usage: /removegrp <group_id> OR run inside group to remove it.");
  allowedGroups = allowedGroups.filter((g) => g !== id);
  ctx.reply(`❌ Group ${id} removed from allowed list`);
  console.log(`Owner removed allowed group ${id}`);
});

// addescrower: two ways -> reply to target user's message OR /addescrower @username OR /addescrower <tg_id>
bot.command("addescrower", async (ctx) => {
  if (ctx.from.id !== OWNER_ID) return ctx.reply("⛔ Only owner can use this command.");
  // If reply to a user's message -> add that user id
  if (ctx.message.reply_to_message) {
    const u = ctx.message.reply_to_message.from;
    escrowers.set(u.id, u.username || null);
    ctx.reply(`✅ Escrower added: ${u.username ? "@" + u.username : u.first_name + " (id:"+u.id+")"}`);
    console.log(`Escrower added by reply: ${u.id} (${u.username})`);
    return;
  }
  const parts = ctx.message.text.split(" ").filter(Boolean);
  if (parts.length < 2) return ctx.reply("⚠️ Usage: Reply to user's message with /addescrower OR /addescrower @username OR /addescrower <numeric_id>");
  const target = parts[1];
  // numeric id?
  if (/^\d+$/.test(target)) {
    const id = Number(target);
    escrowers.set(id, null);
    ctx.reply(`✅ Escrower added by id: ${id}`);
    console.log(`Escrower added by id: ${id}`);
    return;
  }
  // try to resolve @username
  try {
    const resolved = await resolveUsernameToId(target.startsWith("@") ? target : "@" + target);
    if (resolved) {
      escrowers.set(resolved.id, resolved.username || null);
      ctx.reply(`✅ Escrower added: ${resolved.username ? "@" + resolved.username : resolved.first_name}`);
      console.log(`Escrower added by username resolve: ${resolved.id} (${resolved.username})`);
      return;
    } else {
      ctx.reply("⚠️ Could not resolve username. You can reply to that user's message with /addescrower to add by id.");
    }
  } catch (e) {
    console.error("addescrower error:", e);
    ctx.reply("❌ Error while adding escrower.");
  }
});

bot.command("removeescrower", (ctx) => {
  if (ctx.from.id !== OWNER_ID) return ctx.reply("⛔ Only owner can use this command.");
  if (ctx.message.reply_to_message) {
    const u = ctx.message.reply_to_message.from;
    escrowers.delete(u.id);
    ctx.reply(`❌ Escrower removed: ${u.username ? "@" + u.username : u.first_name + " (id:"+u.id+")"}`);
    console.log(`Escrower removed by reply: ${u.id}`);
    return;
  }
  const parts = ctx.message.text.split(" ").filter(Boolean);
  if (parts.length < 2) return ctx.reply("⚠️ Usage: Reply to user's message with /removeescrower OR /removeescrower @username OR /removeescrower <numeric_id>");
  const target = parts[1];
  if (/^\d+$/.test(target)) {
    escrowers.delete(Number(target));
    ctx.reply(`❌ Escrower removed: ${target}`);
    console.log(`Escrower removed by id: ${target}`);
    return;
  }
  // try to remove by username value in map (if exists)
  for (const [id, uname] of escrowers.entries()) {
    if (uname && ("@" + uname).toLowerCase() === target.toLowerCase()) {
      escrowers.delete(id);
      ctx.reply(`❌ Escrower removed: ${target}`);
      console.log(`Escrower removed by username: ${id} (${uname})`);
      return;
    }
  }
  ctx.reply("⚠️ Escrower not found. You can reply to that user's message with /removeescrower.");
});

bot.command("escrowers", async (ctx) => {
  if (ctx.from.id !== OWNER_ID) return ctx.reply("⛔ Only owner can use this command.");
  if (escrowers.size === 0) return ctx.reply("No escrowers added yet.");
  let lines = [];
  for (const [id, username] of escrowers.entries()) {
    if (username) lines.push(`• @${username} (id: ${id})`);
    else {
      // try to fetch user for friendly name
      try {
        const info = await bot.telegram.getChat(id);
        const name = info.username ? "@" + info.username : (info.first_name || "user");
        lines.push(`• ${name} (id: ${id})`);
      } catch {
        lines.push(`• id: ${id}`);
      }
    }
  }
  ctx.reply(`🧑‍💼 Escrowers:\n${lines.join("\n")}`);
});

// =============================
// ESCROW FLOW
// =============================

// /add
bot.command("add", async (ctx) => {
  try {
    if (!isGroupAllowed(ctx)) return;
    if (!escrowers.has(ctx.from.id)) return ctx.reply("⛔ Only approved escrowers can use this command. Owner can add you with /addescrower (reply to your message).");
    if (!ctx.message.reply_to_message) return ctx.reply("⚠️ Please reply to the DEAL FORM message when using /add.");

    const text = ctx.message.reply_to_message.text || "";
    // Extract buyer
    const buyerMatch = text.match(/BUYER\s*:\s*(\S+)/i) || text.match(/BUYER\s*:\s*(.+)/i);
    const sellerMatch = text.match(/SELLER\s*:\s*(\S+)/i) || text.match(/SELLER\s*:\s*(.+)/i);
    const amtMatch = text.match(/DEAL\s*AMOUNT\s*:\s*([\d,]+)\s*₹?/i) || text.match(/DEAL\s*AMOUNT\s*:\s*([^\n\r]+)/i);

    const buyerRaw = buyerMatch ? buyerMatch[1].trim() : null;
    const sellerRaw = sellerMatch ? sellerMatch[1].trim() : null;
    const amtRaw = amtMatch ? amtMatch[1].trim() : null;

    if (!buyerRaw || !sellerRaw || !amtRaw) {
      return ctx.reply("⚠️ Couldn't parse form. Make sure form lines are like:\nBUYER : @buyer_username\nSELLER : @seller_username\nDEAL AMOUNT : 50000\n(Or reply to a correctly formatted form.)");
    }

    const buyerDisplay = safeNameFromMention(buyerRaw) || buyerRaw;
    const sellerDisplay = safeNameFromMention(sellerRaw) || sellerRaw;
    const amount = ensureNumber(amtRaw);
    if (!amount || isNaN(amount) || amount <= 0) return ctx.reply("⚠️ Invalid amount parsed from form.");

    const tid = genTradeID();

    // Update stats using display names
    updateStats(buyerDisplay, sellerDisplay, (ctx.from.username || ("id" + ctx.from.id)), amount);

    const replyText =
      `💰 Payment Received ✅\n#TID${tid}\n\n👤 Buyer: ${buyerRaw}\n🛒 Seller: ${sellerRaw}\n💵 Amount: ₹${amount}\n\n⚡ Powered by: @TrustlyEscrow\n🧑‍💼 Escrower ~ ${ctx.from.username ? "@" + ctx.from.username : ctx.from.first_name}`;

    await ctx.reply(replyText, { reply_to_message_id: ctx.message.reply_to_message.message_id });
    console.log(`/add executed by ${ctx.from.id} in chat ${ctx.chat ? ctx.chat.id : "private"} — TID${tid} — amount ${amount}`);
  } catch (err) {
    console.error("Error in /add:", err);
    ctx.reply("❌ Something went wrong while processing /add.");
  }
});

// /complete
bot.command("complete", async (ctx) => {
  try {
    if (!isGroupAllowed(ctx)) return;
    if (!escrowers.has(ctx.from.id)) return ctx.reply("⛔ Only approved escrowers can use this command. Owner can add you with /addescrower (reply to your message).");
    if (!ctx.message.reply_to_message) return ctx.reply("⚠️ Please reply to the DEAL FORM message when using /complete.");

    const text = ctx.message.reply_to_message.text || "";
    const buyerMatch = text.match(/BUYER\s*:\s*(\S+)/i) || text.match(/BUYER\s*:\s*(.+)/i);
    const sellerMatch = text.match(/SELLER\s*:\s*(\S+)/i) || text.match(/SELLER\s*:\s*(.+)/i);
    const amtMatch = text.match(/DEAL\s*AMOUNT\s*:\s*([\d,]+)\s*₹?/i) || text.match(/DEAL\s*AMOUNT\s*:\s*([^\n\r]+)/i);

    const buyerRaw = buyerMatch ? buyerMatch[1].trim() : null;
    const sellerRaw = sellerMatch ? sellerMatch[1].trim() : null;
    const amtRaw = amtMatch ? amtMatch[1].trim() : null;

    if (!buyerRaw || !sellerRaw || !amtRaw) {
      return ctx.reply("⚠️ Couldn't parse form. Make sure form lines are like:\nBUYER : @buyer_username\nSELLER : @seller_username\nDEAL AMOUNT : 50000");
    }

    const buyerDisplay = safeNameFromMention(buyerRaw) || buyerRaw;
    const sellerDisplay = safeNameFromMention(sellerRaw) || sellerRaw;
    const amount = ensureNumber(amtRaw);
    if (!amount || isNaN(amount) || amount <= 0) return ctx.reply("⚠️ Invalid amount parsed from form.");

    const tid = genTradeID();

    const replyText =
      `🎉 DEAL COMPLETED ✅\n#TID${tid}\n\n🛒 Seller: ${sellerRaw}\n👤 Buyer: ${buyerRaw}\n💵 Released/Refunded Amount: ₹${amount}\n\n⚡ Powered by: @TrustlyEscrow\n🧑‍💼 Escrower ~ ${ctx.from.username ? "@" + ctx.from.username : ctx.from.first_name}`;

    await ctx.reply(replyText, { reply_to_message_id: ctx.message.reply_to_message.message_id });
    console.log(`/complete executed by ${ctx.from.id} in chat ${ctx.chat ? ctx.chat.id : "private"} — TID${tid} — amount ${amount}`);
  } catch (err) {
    console.error("Error in /complete:", err);
    ctx.reply("❌ Something went wrong while processing /complete.");
  }
});

// =============================
// LEADERBOARD MENU
// =============================
bot.command("leaderboard", (ctx) => {
  if (!isGroupAllowed(ctx)) return;
  ctx.reply(
    "🏆 ESCROW EXPRESS LEADERBOARD 🏆\n\nChoose an option ⬇️",
    Markup.inlineKeyboard([
      [Markup.button.callback("🧑‍💼 Escrowers", "escrowers_lead")],
      [Markup.button.callback("💎 Users", "users_lead")],
      [Markup.button.callback("📈 My Stats", "my_stats")],
    ])
  );
});

bot.action("escrowers_lead", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText(`🧑‍💼 Top Escrowers:\n${getTop(stats.escrowers)}`);
});

bot.action("users_lead", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText(`💎 Top Users:\n${getTop(stats.users)}`);
});

bot.action("my_stats", (ctx) => {
  ctx.answerCbQuery();
  const uname = ctx.from.username || ("id" + ctx.from.id);
  const u = stats.users[uname] || { volume: 0, deals: 0 };
  const e = stats.escrowers[uname] || { volume: 0, deals: 0 };
  ctx.editMessageText(`📊 My Stats (@${ctx.from.username || ctx.from.first_name})\n\n💵 User Volume: ₹${u.volume} | Deals: ${u.deals}\n🧑‍💼 Escrow Volume: ₹${e.volume} | Deals: ${e.deals}`);
});

// Start
bot.start((ctx) => {
  ctx.reply("🤖 Escrow Express active. Use /leaderboard to see stats. Owner: use /addgrp inside a group to enable bot there.");
});
bot.launch();
console.log("🚀 Bot is running (updated).");
