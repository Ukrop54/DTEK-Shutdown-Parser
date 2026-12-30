const PAGE_URL = "https://hromadske.od.ua/ru/grafik-otklyucheniya-sveta/";

const HROMADSKE_QUEUE = "5.1";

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

function getTimestamp(date) {
   const [year, month, day] = date.split("-").map(Number);
   return Date.UTC(year, month - 1, day, 12) / 1000;
}

function extractSchedule(html, queue) {
   const tableMatch = html.match(/<table\b[^>]*class=["'][^"']*\bsvitlo-table\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);

   if (!tableMatch) {
      throw new Error("Таблица графика не найдена");
   }

   const table = tableMatch[1];

   const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;

   let row;
   let queueRow = null;

   while ((row = rowRegex.exec(table)) !== null) {
      const rowHTML = row[1];

      const header = rowHTML.match(/<th\b[^>]*>([\s\S]*?)<\/th>/i);

      if (!header) continue;

      const rowQueue = header[1].replace(/<[^>]*>/g, "").trim();

      if (rowQueue === queue) {
         queueRow = rowHTML;
         break;
      }
   }

   if (!queueRow) {
      throw new Error(`Очередь ${queue} не найдена`);
   }

   const cells = [...queueRow.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];

   if (cells.length !== 24) {
      throw new Error(`получено ${cells.length} из 24 ячеек`);
   }

   const statusMap = {
      "is-o": "yes",
      "is-f": "no",
      "is-a": "first",
      "is-b": "second",
   };

   return cells.map((cell) => {
      const classMatch = cell[1].match(/\bclass=["']([^"']+)["']/i);

      if (!classMatch) {
         throw new Error("У ячейки отсутствует class");
      }

      const classes = classMatch[1].split(/\s+/);
      const statusClass = classes.find((name) => Object.hasOwn(statusMap, name));

      if (!statusClass) {
         throw new Error(`Неизвестный статус: ${classMatch[1]}`);
      }

      return statusMap[statusClass];
   });
}

export async function getHromadske() {
   const response = await fetch(PAGE_URL, {
      headers: {
         "User-Agent": "Mozilla/5.0",
         Accept: "text/html",
         "Accept-Language": "ru-RU,ru;q=0.9,uk;q=0.8",
      },
   });

   if (!response.ok) {
      throw new Error(`Hromadske HTTP ${response.status}`);
   }

   const html = await response.text();

   if (!html.includes("svitlo-table")) {
      throw new Error("В полученном HTML нет таблицы графика");
   }

   const date = getKyivDate();
   const schedule = extractSchedule(html, HROMADSKE_QUEUE);

   return {
      success: true,
      address: {
         city: "с-ще Мигаєве",
         street: "вул. Молодіжна",
         house: "2",
      },

      queue: {
         code: HROMADSKE_QUEUE,
         name: `Очередь ${HROMADSKE_QUEUE}`,
      },

      fact: {
         date: getTimestamp(date),
         schedule,
      },

      timeZone: "Europe/Kyiv",
   };
}
