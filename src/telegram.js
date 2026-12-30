import { getDTEK } from "./DTEK-parsing.js";
import { getHromadske } from "./hromadske-parsing.js";

function esc(text) {
   return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const DTEK_CONFIG = {
   city: "с-ще Мигаєве",
   street: "вул. Молодіжна",
   house: "2",
};

const statusNames = {
   yes: "Есть",
   no: "Нет",
   first: "Нет первые 30 минут",
   second: "Нет вторые 30 минут",
   maybe: "Возможно отключение",
   mfirst: "Возможно отключение первые 30 минут",
   msecond: "Возможно отключение вторые 30 минут",
};

async function updateSchedule(env) {
   let data;
   let source = "Hromadske";

   try {
      data = await getHromadske();

      if (!data.success) {
         throw new Error(data.error || "Hromadske parsing error");
      }
   } catch (error) {
      console.error(`Hromadske parsing error: ${error.message}`);
      source = "DTEK";

      const request = new Request("https://worker.local/api/DTEK-parsing", {
         method: "POST",
         headers: {
            "Content-Type": "application/json",
         },
         body: JSON.stringify({
            city: DTEK_CONFIG.city,
            street: DTEK_CONFIG.street,
            house: DTEK_CONFIG.house,
         }),
      });

      const response = await getDTEK(request, env);
      data = await response.json();

      if (!response.ok || !data.success) {
         throw new Error(data.error || `HTTP ${response.status}`);
      }
   }

   const date = new Date(data.fact.date * 1000);

   const formattedDate = new Intl.DateTimeFormat("uk-UA", {
      timeZone: "Europe/Kyiv",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
   }).format(date);

   const weekday = new Intl.DateTimeFormat("ru-RU", {
      timeZone: "Europe/Kyiv",
      weekday: "long",
   }).format(date);

   const now = new Date();

   const curr = {
      hour: Number(
         new Intl.DateTimeFormat("en-GB", {
            timeZone: "Europe/Kyiv",
            hour: "2-digit",
            hourCycle: "h23",
         }).format(now)
      ),

      minute: Number(
         new Intl.DateTimeFormat("en-GB", {
            timeZone: "Europe/Kyiv",
            minute: "2-digit",
         }).format(now)
      ),
   };

   const currentMinutes = curr.hour * 60 + curr.minute;

   function timeToMinutes(time) {
      const [h, m] = time.split(":").map(Number);
      return h * 60 + m;
   }

   function minutesToTime(minutes) {
      const hours = Math.floor(minutes / 60);
      const mins = minutes % 60;

      return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
   }

   let rows = [];

   if (source === "Hromadske") {
      if (!Array.isArray(data.fact.schedule) || data.fact.schedule.length !== 24) {
         throw new Error("Некорректный формат расписания Hromadske");
      }

      rows = data.fact.schedule.map((status, index) => {
         const start = index * 60;
         const end = start + 60;

         return {
            start,
            end,
            time: `${minutesToTime(start)}–${minutesToTime(end)}`,
            status,
         };
      });
   } else {
      for (let hour = 1; hour <= 24; hour++) {
         const key = String(hour);
         const status = data.fact.schedule?.[key];
         const time = data.timeZone?.[key];

         if (!time) continue;

         const start = timeToMinutes(time[1]);

         rows.push({
            start,
            end: start + 60,
            time: `${time[1]}–${time[2]}`,
            status,
         });
      }
   }

   const currstatusraw = rows.find((row) => currentMinutes >= row.start && currentMinutes < row.end)?.status;

   const outageIntervals = [];

   for (const row of rows) {
      if (row.status === "no") {
         outageIntervals.push({
            start: row.start,
            end: row.end,
         });
      } else if (row.status === "first") {
         outageIntervals.push({
            start: row.start,
            end: row.start + 30,
         });
      } else if (row.status === "second") {
         outageIntervals.push({
            start: row.start + 30,
            end: row.end,
         });
      }
   }

   const outagePeriods = [];

   for (const interval of outageIntervals) {
      const lastPeriod = outagePeriods[outagePeriods.length - 1];

      if (lastPeriod && lastPeriod.end === interval.start) {
         lastPeriod.end = interval.end;
      } else {
         outagePeriods.push({
            start: interval.start,
            end: interval.end,
         });
      }
   }

   let totalMinutes = 0;

   for (const period of outagePeriods) {
      totalMinutes += period.end - period.start;
   }

   const hours = Math.floor(totalMinutes / 60);
   const minutes = totalMinutes % 60;

   function hmformatting(a) {
      const h = Math.floor(a / 60);
      const m = a % 60;

      return { h, m };
   }

   function hmTextFormat(h, m) {
      const parts = [];

      if (h) parts.push(`${h} ч.`);
      if (m) parts.push(`${m} мин.`);

      return parts.join(" ") || "меньше минуты";
   }

   const nextsdPeriod = outagePeriods.find((period) => period.start > currentMinutes);

   let nextorcurrent = "Следующего отключения не ожидается";

   const currperiod = outagePeriods.find((period) => currentMinutes >= period.start && currentMinutes < period.end);

   if (currperiod) {
      const currSDduration = currentMinutes - currperiod.start;
      const { h, m } = hmformatting(currSDduration);

      nextorcurrent = `Света нет на протяжении: <b>${hmTextFormat(h, m)}</b>`;
   } else if (nextsdPeriod) {
      const waitm = nextsdPeriod.start - currentMinutes;
      const { h, m } = hmformatting(waitm);

      nextorcurrent = `Следующее отключение через: <b>${hmTextFormat(h, m)}</b>`;
   }

   let periodsText = "";

   if (outagePeriods.length === 0) {
      periodsText = "Отключений не запланировано.";
   } else {
      periodsText = outagePeriods
         .map((period) => {
            const duration = period.end - period.start;
            const { h, m } = hmformatting(duration);

            let periodText = `${minutesToTime(period.start)}–${minutesToTime(period.end)} | ${hmTextFormat(h, m)}`;

            if (currentMinutes < period.start) {
               const waitm = period.start - currentMinutes;
               const { h: wh, m: wm } = hmformatting(waitm);

               periodText += ` (через ${hmTextFormat(wh, wm)})`;
            }

            if (currentMinutes >= period.start && currentMinutes < period.end) {
               return `<b>${periodText}</b>`;
            } else if (currentMinutes >= period.end) {
               return `<s>${periodText}</s>`;
            }

            return periodText;
         })
         .join("\n");
   }

   let currstatus = "";

   if (currstatusraw === "first") {
      currstatus = curr.minute < 30 ? "нет" : "есть";
   } else if (currstatusraw === "second") {
      currstatus = curr.minute < 30 ? "есть" : "нет";
   } else {
      currstatus = (statusNames[currstatusraw] || "нет данных").toLowerCase();
   }

   const currlight =
      currstatus === "есть" ? `свет <b>${currstatus}</b>` : currstatus === "нет" ? `света <b>${currstatus}</b>` : "нет данных по свету";

   const cacheWarning = data._cache?.stale ? `\nПоследнее обновление кэша: ${Math.round(data._cache.ageMs / 60000)} мин. назад` : "";

   const updateInfo = data.updates?.fact ? `Последнее обновление: ${esc(data.updates.fact)}` : ``;

   const statusText =
      `Статус отключений на ${weekday}, ${formattedDate}\n\n` +
         `Сейчас ${currlight}\n` +
         nextorcurrent +
         `\nВсего без света: <b>${hours} ч. ${minutes} мин.</b>\n\n` +
         `Отключения:\n${periodsText}\n\n` +
         updateInfo || "" + cacheWarning;

   const addressText = source === "Hromadske" ? "" : `Адрес: ${esc(data.address.city)}, ${esc(data.address.street)}, ${esc(data.address.house)}\n`;
   console.log("curr source: " + source);

   const queueName = data.queue?.name || "Очередь не указана";

   const scheduleText =
      `График на ${weekday}, ${formattedDate}\n` +
      addressText +
      `(${esc(queueName)})\n\n` +
      rows
         .map((row) => {
            let formattedTime = row.time;

            if (currentMinutes >= row.start && currentMinutes < row.end) {
               formattedTime = `<b>${row.time}</b>`;
            } else if (currentMinutes >= row.end) {
               formattedTime = `<s>${row.time}</s>`;
            }

            return `${formattedTime} — ${statusNames[row.status] || row.status || "Нет данных"}`;
         })
         .join("\n") +
      `\n\n` +
      updateInfo +
      cacheWarning;

   return {
      statusText,
      scheduleText,
   };
}

async function dateinfos() {
   const now = Date.now(); //ms
   const currdate = new Date(); //date
   const bdayraw = new Date(currdate.getFullYear(), 0, 25);
   const us = new Date(2026, 9, 8, 20, 40, 0, 0);

   const bday = currdate > bdayraw ? new Date(new Date(bdayraw).setFullYear(bdayraw.getFullYear() + 1)) : new Date(bdayraw);
   const todr = Math.ceil((bday.getTime() - now) / 1000 / 60 / 60 / 24) || " С ДНЕМ РОЖДЕНИЯ 🥳 ";
   const together = ~~((now - us.getTime()) / 1000 / 60 / 60 / 24);

   // const itodr = now.getFullYear() ==  now.getDate() == bday.getDate() ? "С ДНЕМ РОЖДЕНИЯ 🥳" : now.getDate() > bday.getDate() ? ""

   // const now = now.getMonth() >=2 && now.getMonth() <= 10 ? new Date(`${Date.UTC().getFullYear()}-01-25T00:00:00+02:00`) : new Date(`${Date.now().getFullYear()}-01-25T00:00:00+03:00`);
   // const ms = date.getTime();

   // const currttable = now.getMonth() > 0 && now.getDate() > 25 ? now.getFullYear() + 1 : now.getFullYear();
   // const bday = new Date(currttable, 0, 25, 0, 0, 0, 0);

   return { todr, together };
}

async function telegramRequest(BOT_TOKEN, method, data) {
   const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: {
         "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
   });

   const result = await response.json();

   console.log("tg api:", {
      method,
      status: response.status,
      ok: result.ok,
   });

   if (!response.ok || !result.ok) {
      console.error("Telegram API error:", result.description);

      if (result.description?.includes("can't parse entities")) {
         const text = data.text || "";

         console.error("Message length:", text.length);
         console.error("HTML tags found:", text.match(/<\/?[a-z][^>]*>/gi));
      }

      throw new Error(result.description || `Telegram API error: ${response.status}`);
   }

   return result;
}

async function sendMenu(BOT_TOKEN, chatId) {
   return telegramRequest(BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: "Информация: ",

      reply_markup: {
         keyboard: [
            [
               {
                  text: "Статус отключений",
               },
               {
                  text: "Полный график",
               },
            ],
         ],

         resize_keyboard: true,
         is_persistent: true,
      },
   });
}

export async function handleTelegram(request, env) {
   if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
   }

   if (!env.BOT_TOKEN) {
      return new Response("BOT_TOKEN is not configured", { status: 500 });
   }

   if (env.TELEGRAM_WEBHOOK_SECRET && request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
   }

   try {
      const update = await request.json();

      if (!update.message) {
         return new Response("OK");
      }

      const message = update.message;
      const chatId = message.chat.id;
      const text = message.text || "";

      if (text.startsWith("/start")) {
         await sendMenu(env.BOT_TOKEN, chatId);
      } else if (text === "Статус отключений" || text === "Полный график") {
         const act = text === "Статус отключений" ? "status" : "schedule";

         try {
            const schedule = await updateSchedule(env);
            const dis = await dateinfos();

            let replyText = act === "status" ? schedule.statusText : schedule.scheduleText;
            if (chatId == "6351924630" || (chatId == "1352317933" && act == "status")) {
               replyText += `\nДо дэрэ: ${dis.todr}д. | Вместе: ${dis.together}д.`;
            }

            await telegramRequest(env.BOT_TOKEN, "sendMessage", {
               chat_id: chatId,
               text: replyText,
               parse_mode: "HTML",
            });
         } catch (error) {
            console.error("Ошибка получения расписания:", error);

            await telegramRequest(env.BOT_TOKEN, "sendMessage", {
               chat_id: chatId,
               text: "Ошибка. Беда с дтеком чи с данными. Повторись позже",
            });
         }
      } else if (text.startsWith("Тане: ")) {
         await telegramRequest(env.BOT_TOKEN, "sendMessage", {
            chat_id: "6351924630",
            text: text.slice(6),
         });
      } else if (text.startsWith("Мне: ")) {
         await telegramRequest(env.BOT_TOKEN, "sendMessage", {
            chat_id: "1352317933",
            text: text.slice(5),
         });
      } else if (text === "!" && String(chatId) === "1352317933") {
         await telegramRequest(env.BOT_TOKEN, "sendMessage", {
            chat_id: "1352317933",
            text: "Статистика пока не настроена.",
         });
      }

      return new Response("OK");
   } catch (error) {
      console.error("Telegram webhook error:", error.message);

      return new Response("Internal Server Error", { status: 500 });
   }
}
