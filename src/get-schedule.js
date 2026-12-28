const PAGE_URL = "https://www.dtek-oem.com.ua/ua/shutdowns";
const AJAX_URL = "https://www.dtek-oem.com.ua/ua/ajax";

const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX_AGE = 120 * 60 * 1000;

function getKyivDate() {
   const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
   }).formatToParts(new Date());

   const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));

   return `${values.year}-${values.month}-${values.day}`;
}

async function getCacheKey(city, street, house, date) {
   const data = new TextEncoder().encode(`${city}|${street}|${house}|${date}`);

   const hash = await crypto.subtle.digest("SHA-256", data);

   return Array.from(new Uint8Array(hash))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
}

async function getCachedSchedule(env, key) {
   const cached = await env.DTEK_CACHE.get(key, "json");
   return cached || null;
}

async function saveCachedSchedule(env, key, data) {
   await env.DTEK_CACHE.put(
      key,
      JSON.stringify({
         cachedAt: Date.now(),
         data,
      })
   );
}

// function extractObject(html, variableName) {
//    const start = html.indexOf(`${variableName} =`);

//    if (start === -1) {
//       throw new Error(`Не найден объект ${variableName}`);
//    }

//    const objectStart = html.indexOf("{", start);

//    if (objectStart === -1) {
//       throw new Error(`Не найдено начало объекта ${variableName}`);
//    }

//    let depth = 0;
//    let inString = false;
//    let quote = "";
//    let escaped = false;

//    for (let i = objectStart; i < html.length; i++) {
//       const char = html[i];

//       if (inString) {
//          if (escaped) {
//             escaped = false;
//          } else if (char === "\\") {
//             escaped = true;
//          } else if (char === quote) {
//             inString = false;
//          }

//          continue;
//       }

//       if (char === '"' || char === "'" || char === "`") {
//          inString = true;
//          quote = char;
//       } else if (char === "{") {
//          depth++;
//       } else if (char === "}") {
//          depth--;

//          if (depth === 0) {
//             return JSON.parse(html.slice(objectStart, i + 1).replace(/'/g, '"'));
//          }
//       }
//    }

//    throw new Error(`Не удалось извлечь объект ${variableName}`);
// }

function extractObject(html, variableName) {
   const start = html.indexOf(`${variableName} =`);

   if (start === -1) {
      throw new Error(`Не найден объект ${variableName}`);
   }

   const objectStart = html.indexOf("{", start);

   let depth = 0;
   let inString = false;
   let quote = "";
   let escaped = false;

   for (let i = objectStart; i < html.length; i++) {
      const char = html[i];

      if (inString) {
         if (escaped) {
            escaped = false;
         } else if (char === "\\") {
            escaped = true;
         } else if (char === quote) {
            inString = false;
         }

         continue;
      }

      if (char === '"' || char === "'" || char === "`") {
         inString = true;
         quote = char;
      } else if (char === "{") {
         depth++;
      } else if (char === "}") {
         depth--;

         if (depth === 0) {
            const objectText = html.slice(objectStart, i + 1);

            try {
               return JSON.parse(objectText);
            } catch (error) {
               console.log("Проблема в объекте:", variableName);
               console.log("Фрагмент около ошибки:", objectText.slice(11400, 11600));

               throw error;
            }
         }
      }
   }

   throw new Error(`Не удалось извлечь объект ${variableName}`);
}

function getMeta(html, name) {
   const tags = html.match(/<meta\b[^>]*>/gi) || [];

   for (const tag of tags) {
      const nameMatch = tag.match(/\bname=["']([^"']+)["']/i);
      const contentMatch = tag.match(/\bcontent=["']([^"']*)["']/i);

      if (nameMatch?.[1] !== name) continue;

      return contentMatch?.[1] || null;
   }

   return null;
}

async function fetchDtekData(retries = 3) {
   let lastError;

   for (let attempt = 1; attempt <= retries; attempt++) {
      try {
         const response = await fetch(PAGE_URL, {
            headers: {
               "User-Agent": "Mozilla/5.0",
               Accept: "text/html",
               "Accept-Language": "uk-UA,uk;q=0.9,en;q=0.8",
            },
         });

         if (!response.ok) {
            throw new Error(`DTEK HTTP ${response.status}`);
         }

         const html = await response.text();

         // const streets = extractObject(html, "DisconSchedule.streets");
         // const preset = extractObject(html, "DisconSchedule.preset");
         // const fact = extractObject(html, "DisconSchedule.fact");
         let streets, preset, fact;

         try {
            streets = extractObject(html, "DisconSchedule.streets");
            console.log("STREETS type:", typeof streets);
            console.log("STREETS keys:", Object.keys(streets).slice(0, 10));
            console.log("MIGAYEVE:", JSON.stringify(streets["с-ще Мигаєве"]).slice(0, 2000));
         } catch (error) {
            throw new Error("STREETS: " + error.message);
         }

         try {
            preset = extractObject(html, "DisconSchedule.preset");
            console.log("PRESET parsed");
         } catch (error) {
            throw new Error("PRESET: " + error.message);
         }

         try {
            fact = extractObject(html, "DisconSchedule.fact");
            console.log("FACT parsed");
         } catch (error) {
            throw new Error("FACT: " + error.message);
         }

         const cookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [response.headers.get("set-cookie")].filter(Boolean);

         return {
            html,
            cookies,
            streets,
            preset,
            fact,
         };
      } catch (error) {
         lastError = error;

         if (attempt < retries) {
            await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
         }
      }
   }

   throw lastError;
}

function jsonResponse(status, data) {
   return new Response(JSON.stringify(data), {
      status,
      headers: {
         "Content-Type": "application/json; charset=utf-8",
      },
   });
}

export async function getSchedule(request, env) {
   if (request.method !== "POST") {
      return jsonResponse(405, {
         success: false,
         error: "Method not allowed",
      });
   }

   let body;

   try {
      body = await request.json();
   } catch {
      return jsonResponse(400, {
         success: false,
         error: "Invalid JSON",
      });
   }

   const city = String(body.city || "").trim();
   const street = String(body.street || "").trim();
   const house = String(body.house || "").trim();

   if (!city || !street || !house) {
      const missed = city == "" ? "city" : street ? "street" : "house";
      return jsonResponse(400, {
         success: false,
         error: "Не указаны " + missed,
      });
   }

   const date = getKyivDate();
   const cacheKey = await getCacheKey(city, street, house, date);

   let cached;

   try {
      cached = await getCachedSchedule(env, cacheKey);
   } catch (error) {
      console.error("Cache read error:", error.message);
   }

   const cacheAge = cached ? Date.now() - cached.cachedAt : Infinity;

   if (cached && cacheAge <= CACHE_TTL) {
      return jsonResponse(200, {
         ...cached.data,
         _cache: {
            cached: true,
            stale: false,
            ageMs: cacheAge,
            savedAt: cached.cachedAt,
         },
      });
   }

   try {
      const { html, cookies, streets, preset, fact } = await fetchDtekData(3);

      if (!streets[city] || !streets[city].includes(street)) {
         throw new Error("Город или улица не найдены");
      }

      const csrfToken = getMeta(html, "csrf-token");
      const csrfParam = getMeta(html, "csrf-param");

      if (!csrfToken || !csrfParam) {
         throw new Error("Не удалось получить CSRF-токен");
      }

      const params = new URLSearchParams();

      params.set("method", "getHomeNum");
      params.set("data[0][name]", "city");
      params.set("data[0][value]", city);
      params.set("data[1][name]", "street");
      params.set("data[1][value]", street);
      params.set("data[2][name]", "house_num");
      params.set("data[2][value]", house);
      params.set("data[3][name]", "updateFact");
      params.set("data[3][value]", fact.update);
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
            Cookie: cookies.map((cookie) => cookie.split(";")[0]).join("; "),
         },
         body: params,
      });

      if (!ajaxResponse.ok) {
         throw new Error(`DTEK AJAX HTTP ${ajaxResponse.status}`);
      }

      const result = await ajaxResponse.json();

      if (!result.result) {
         throw new Error("DTEK не вернул результат запроса");
      }

      const houseData = result.data?.[house];

      if (!houseData) {
         throw new Error("Данные указанного дома не найдены");
      }

      const queueList = Array.isArray(houseData.sub_type_reason) ? houseData.sub_type_reason : [houseData.sub_type_reason];

      const queue = queueList.find((item) => /^GPV\d+\.\d+$/.test(String(item)));

      if (!queue) {
         throw new Error("Не удалось определить очередь отключений");
      }

      const factDate = String(fact.today);
      const factSchedule = fact.data?.[factDate]?.[queue];
      const presetSchedule = preset.data?.[queue];

      const data = {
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
            preset: preset.update,
         },
         fact: {
            date: factDate,
            schedule: factSchedule,
         },
         preset: {
            days: preset.days,
            schedule: presetSchedule,
         },
         timeZone: preset.time_zone,
         timeType: preset.time_type,
      };

      const savedAt = Date.now();

      try {
         await saveCachedSchedule(env, cacheKey, data);
      } catch (error) {
         console.error("Cache write error:", error.message);
      }

      return jsonResponse(200, {
         ...data,
         _cache: {
            cached: false,
            stale: false,
            ageMs: 0,
            savedAt,
         },
      });
   } catch (error) {
      console.error("Schedule error:", error.message);

      if (cached && cacheAge <= CACHE_MAX_AGE) {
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

      return jsonResponse(500, {
         success: false,
         error: error.message,
         cacheAvailable: Boolean(cached),
      });
   }
}
