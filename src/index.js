import { getSchedule } from "./get-schedule.js";
import { handleTelegram } from "./telegram.js";

export default {
   async fetch(request, env) {
      const url = new URL(request.url);

      if (url.pathname === "/webhook") {
         return handleTelegram(request, env);
      }

      if (url.pathname === "/api/get-schedule") {
         return getSchedule(request, env);
      }

      return env.ASSETS.fetch(request);
   },
};
