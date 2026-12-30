import { getDTEK } from "./DTEK-parsing.js";
import { getHromadske } from "./hromadske-parsing.js";
import { handleTelegram } from "./telegram.js";
import { testSource } from "./sourcet.js";

export default {
   async fetch(request, env) {
      const url = new URL(request.url);

      if (url.pathname === "/webhook") {
         return handleTelegram(request, env);
      }

      if (url.pathname === "/api/DTEK-parsing") {
         return getDTEK(request, env);
      }
      if (url.pathname === "/api/hromadske-parsing.js") {
         return getHromadske(request, env);
      }
      if (url.pathname === "/api/sourcet") {
         try {
            const result = await testSource();
            return Response.json(result);
         } catch (error) {
            return Response.json(
               {
                  error: error.message,
               },
               { status: 500 }
            );
         }
      }

      return env.ASSETS.fetch(request);
   },
};
