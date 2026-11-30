import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requirePostgresAuth } from "@/integrations/postgres/auth-middleware";
import { getStationSales } from "@/services/station-sales.service.server";

const StationSalesSchema = z.object({
  branchId: z.string().uuid(),
  startAt: z.string().datetime(),
  endAt: z.string().datetime(),
  businessDayStartTime: z.string().regex(/^\d{2}:\d{2}$/),
});

export const getStationSalesPostgres = createServerFn({ method: "GET" })
  .middleware([requirePostgresAuth])
  .inputValidator((input) => StationSalesSchema.parse(input))
  .handler(async ({ data, context }) => {
    if (!context) {
      throw new Response("Unauthorized", { status: 401 });
    }

    return getStationSales({
      userId: context.userId,
      ...data,
    });
  });
