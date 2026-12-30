const URL = "https://hromadske.od.ua/ru/grafik-otklyucheniya-sveta/";

export async function testSource() {
   const response = await fetch(URL);

   const html = await response.text();

   return {
      status: response.status,
      ok: response.ok,
      contentType: response.headers.get("content-type"),
      htmlLength: html.length,
      hasSchedule: html.includes("svitlo-table"),
      hasStreets: html.includes("svitlo-streets-data"),
   };
}
