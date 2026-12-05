const PAGE_URL = "https://www.dtek-oem.com.ua/ua/shutdowns";
const AJAX_URL = "https://www.dtek-oem.com.ua/ua/ajax";
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX_AGE = 120 * 60 * 1000;

const CACHE_NAME = "dtek-schedule-cache";

const crypto = require("crypto");
const { getStore, connectLambda } = require("@netlify/blobs");

function getKyivDate() {
   const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
   }).formatToParts(new Date());

   const get = (type) => parts.find((p) => p.type === type).value;

   return `${get("year")}-${get("month")}-${get("day")}`;
}

function getCacheKey(city, street, house) {
   const address = `${city}|${street}|${house}|${date}`;

   return crypto.createHash("sha256").update(address).digest("hex");
}

async function getCachedSchedule(key) {
   try {
      const store = getStore(CACHE_NAME);

      const cached = await store.get(key, {
         type: "json",
      });

      return cached || null;
   } catch (error) {
      console.error("Ошибка чтения кэша:", error.message);

      return null;
   }
}

async function saveCachedSchedule(key, data) {
   try {
      // const { getStore } = await import("@netlify/blobs");

      const store = getStore(CACHE_NAME);

      await store.set(
         key,
         JSON.stringify({
            cachedAt: Date.now(),
            data,
         })
      );

      console.log("cached");
   } catch (error) {
      console.error("cache saving err:", error.message);
   }
}

function extractObject(html, variableName) {
   const marker = `DisconSchedule.${variableName}`;
   const markerPosition = html.indexOf(marker);

   if (markerPosition === -1) {
      throw new Error(`Не найден объект ${marker}`);
   }

   const equalPosition = html.indexOf("=", markerPosition);
   const startPosition = html.indexOf("{", equalPosition);

   if (equalPosition === -1 || startPosition === -1) {
      throw new Error(`Некорректное присваивание ${marker}`);
   }

   let depth = 0;
   let inString = false;
   let escaped = false;

   for (let i = startPosition; i < html.length; i++) {
      const char = html[i];

      if (inString) {
         if (escaped) {
            escaped = false;
         } else if (char === "\\") {
            escaped = true;
         } else if (char === '"') {
            inString = false;
         }

         continue;
      }

      if (char === '"') {
         inString = true;
      } else if (char === "{") {
         depth++;
      } else if (char === "}") {
         depth--;

         if (depth === 0) {
            return JSON.parse(html.slice(startPosition, i + 1));
         }
      }
   }

   throw new Error(`Не удалось извлечь ${marker}`);
}

function getMeta(html, name) {
   const tags = html.match(/<meta\b[^>]*>/gi) || [];

   for (const tag of tags) {
      const nameMatch = tag.match(/\bname=["']([^"']+)["']/i);

      if (nameMatch?.[1] !== name) continue;

      const contentMatch = tag.match(/\bcontent=["']([^"']*)["']/i);

      return contentMatch?.[1] || null;
   }

   return null;
}

async function fetchDtekData(retries = 3) {
   let lastError;
   let lastHtml = "";
   let pageResponse;

   for (let attempt = 1; attempt <= retries; attempt++) {
      try {
         pageResponse = await fetch(PAGE_URL, {
            headers: {
               "User-Agent": "Mozilla/5.0",
               Accept: "text/html,application/xhtml+xml",
               "Accept-Language": "uk-UA,uk;q=0.9",
            },
         });

         if (!pageResponse.ok) {
            throw new Error(`ДТЭК вернул HTTP ${pageResponse.status}`);
         }

         lastHtml = await pageResponse.text();

         const streets = extractObject(lastHtml, "streets");
         const preset = extractObject(lastHtml, "preset");
         const fact = extractObject(lastHtml, "fact");

         return {
            pageResponse,
            html: lastHtml,
            streets,
            preset,
            fact,
         };
      } catch (error) {
         lastError = error;

         console.log(`Попытка ${attempt}/${retries}: ${error.message}`);

         if (error.message.includes("HTTP 403")) {
            throw error;
         }

         if (attempt < retries) {
            const delay = attempt * 2000;

            await new Promise((resolve) => setTimeout(resolve, delay));
         }
      }
   }

   const title = lastHtml.match(/<title[^>]*>(.*?)<\/title>/i)?.[1] || "не найден";
   const htmlLength = lastHtml.length;
   const htmlStart = lastHtml.slice(0, 300);

   throw new Error(
      `ДТЭК не удалось получить корректные данные после ${retries} попыток.\n` +
         `Последняя ошибка: ${lastError?.message}\n` +
         `HTML length: ${htmlLength}\n` +
         `Title: ${title}\n` +
         `HTML начало: ${htmlStart}`
   );
}

function jsonResponse(statusCode, data) {
   return {
      statusCode,
      headers: {
         "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(data, null, 2),
   };
}

exports.handler = async function (event) {
   connectLambda(event);

   let cacheKey = null;
   let cached = null;
   try {
      if (event.httpMethod !== "POST") {
         return jsonResponse(405, {
            success: false,
            error: "Используй POST-запрос",
         });
      }

      const body = JSON.parse(event.body || "{}");

      const city = String(body.city || "").trim();
      const street = String(body.street || "").trim();
      const house = String(body.house || "").trim();

      if (!city || !street || !house) {
         return jsonResponse(400, {
            success: false,
            error: "Необходимо указать city, street и house",
         });
      }

      cacheKey = getCacheKey(city, street, house, getKyivDate());
      cached = await getCachedSchedule(cacheKey);

      if (cached?.data && cached.cachedAt) {
         const cacheAge = Date.now() - cached.cachedAt;

         if (cacheAge <= CACHE_TTL) {
            console.log(`fresh cache (${Math.round(cacheAge / 60000)} min ago)`);

            return jsonResponse(200, {
               ...cached.data,

               _cache: {
                  cached: true,
                  stale: true,
                  ageMs: cacheAge,
                  savedAt: cached.cachedAt,
                  refreshError: error.message,
               },
            });
         }
      }

      // const pageResponse = await fetch(PAGE_URL, {
      //    headers: {
      //       "User-Agent": "Mozilla/5.0",
      //       Accept: "text/html,application/xhtml+xml",
      //       "Accept-Language": "uk-UA,uk;q=0.9",
      //    },
      // });

      // if (!pageResponse.ok) {
      //    throw new Error(`ДТЭК вернул HTTP ${pageResponse.status}`);
      // }

      // const html = await pageResponse.text();

      // const streets = extractObject(html, "streets");
      // const preset = extractObject(html, "preset");
      // const fact = extractObject(html, "fact");

      const { pageResponse, html, streets, preset, fact } = await fetchDtekData(3);

      if (!streets[city]) {
         return jsonResponse(404, {
            success: false,
            error: "Населённый пункт не найден",
            city,
         });
      }

      if (!streets[city].includes(street)) {
         return jsonResponse(404, {
            success: false,
            error: "Улица не найдена в выбранном населённом пункте",
            city,
            street,
            availableStreets: streets[city],
         });
      }

      const csrfToken = getMeta(html, "csrf-token");
      const csrfParam = getMeta(html, "csrf-param");

      if (!csrfToken || !csrfParam) {
         throw new Error("Не удалось получить CSRF-токен ДТЭК");
      }

      let setCookies = [];

      if (typeof pageResponse.headers.getSetCookie === "function") {
         setCookies = pageResponse.headers.getSetCookie();
      } else {
         const cookieHeader = pageResponse.headers.get("set-cookie");

         if (cookieHeader) {
            setCookies = [cookieHeader];
         }
      }

      const cookie = setCookies.map((value) => value.split(";")[0]).join("; ");

      const params = new URLSearchParams();

      params.set("method", "getHomeNum");

      const fields = [
         ["city", city],
         ["street", street],
         ["house_num", house],
         ["updateFact", fact.update],
      ];

      fields.forEach(([name, value], index) => {
         params.set(`data[${index}][name]`, name);
         params.set(`data[${index}][value]`, value);
      });

      params.set(csrfParam, csrfToken);

      const ajaxResponse = await fetch(AJAX_URL, {
         method: "POST",
         headers: {
            "User-Agent": "Mozilla/5.0",
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            "X-CSRF-Token": csrfToken,
            Referer: PAGE_URL,
            Origin: "https://www.dtek-oem.com.ua",
            Cookie: cookie,
         },
         body: params.toString(),
      });

      const raw = await ajaxResponse.text();

      let result;

      try {
         result = JSON.parse(raw);
      } catch {
         throw new Error(`Ответ ДТЭК не является JSON. HTTP ${ajaxResponse.status}: ${raw.slice(0, 300)}`);
      }

      if (!ajaxResponse.ok || !result.result) {
         throw new Error("ДТЭК не смог определить очередь для этого адреса");
      }

      const houseData = result.data?.[house];

      if (!houseData) {
         return jsonResponse(404, {
            success: false,
            error: "Номер дома не найден",
            city,
            street,
            house,
         });
      }

      const reasons = Array.isArray(houseData.sub_type_reason) ? houseData.sub_type_reason : [houseData.sub_type_reason];

      const queue = reasons.find((value) => typeof value === "string" && /^GPV\d+\.\d+$/.test(value));

      if (!queue) {
         return jsonResponse(404, {
            success: false,
            error: "Для этого дома не удалось определить очередь",
            address: { city, street, house },
            houseData,
         });
      }

      const factDate = String(fact.today);
      const factSchedule = fact.data?.[factDate]?.[queue] || null;
      const presetSchedule = preset.data?.[queue] || null;

      if (!presetSchedule && !factSchedule) {
         throw new Error(`Расписание очереди ${queue} не найдено`);
      }

      const responseData = {
         success: true,

         address: {
            city,
            street,
            house,
         },

         queue: {
            code: queue,
            name: preset.sch_names?.[queue] || queue,
         },

         updates: {
            fact: fact.update,
            preset: preset.updateFact,
         },

         fact: {
            date: fact.today,
            schedule: factSchedule,
         },

         preset: {
            days: preset.days,
            schedule: presetSchedule,
         },

         timeZone: preset.time_zone,
         timeType: preset.time_type,
      };

      await saveCachedSchedule(cacheKey, responseData);

      return jsonResponse(200, {
         ...responseData,

         _cache: {
            cached: false,
            stale: false,
            ageMs: 0,
            savedAt: Date.now(),
         },
      });
   } catch (error) {
      console.error("Ошибка обновления ДТЭК:", error.message);

      if (cached?.data && cached.cachedAt) {
         const cacheAge = Date.now() - cached.cachedAt;

         if (cacheAge <= CACHE_MAX_AGE) {
            console.log(`weak cache (${Math.round(cacheAge / 60000)} min ago)`);

            return jsonResponse(200, {
               ...cached.data,

               _cache: {
                  cached: true,
                  stale: true,
                  ageMs: cacheAge,
                  savedAt: cached.cachedAt,
                  refreshError: error.message,
               },
            });
         }
      }

      return jsonResponse(500, {
         success: false,
         error: error.message,
         cacheAvailable: false,
      });
   }
};
