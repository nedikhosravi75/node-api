
/**
 * Atyieh Catering - Operations API
 *
 * Forecast and daily consumption calculations.
 * This module is read-only: it does not create documents or change stock.
 */

const parseId = (value) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

const validDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

const validMealType = (value) =>
  ["lunch", "dinner"].includes(value);

const sendError = (reply, statusCode, message) =>
  reply.code(statusCode).send({ status: "error", message });

const numberOf = (value) => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};

async function getAccessibleWarehouse(pool, request, warehouseId) {
  const user = request.user;

  if (!user?.id || !user?.role_code) {
    return {
      error: {
        status: 401,
        message: "ابتدا وارد سامانه شوید.",
      },
    };
  }

  const allowedRoles = [
    "SYSTEM_ADMIN",
    "PROJECT_MANAGER",
    "CENTER_OPERATOR",
    "WAREHOUSE_OPERATOR",
    "SUPERVISOR",
  ];

  if (!allowedRoles.includes(user.role_code)) {
    return {
      error: {
        status: 403,
        message: "دسترسی به این بخش مجاز نیست.",
      },
    };
  }

  const result = await pool.query(
    `SELECT
       w.id,
       w.project_id,
       w.center_id,
       w.warehouse_code,
       w.warehouse_name,
       c.center_name
     FROM warehouses w
     JOIN food_centers c
       ON c.id = w.center_id
      AND c.project_id = w.project_id
     WHERE w.id = $1
       AND w.is_active = true
       AND c.is_active = true`,
    [warehouseId]
  );

  if (!result.rowCount) {
    return {
      error: {
        status: 404,
        message: "انبار انتخاب‌شده یافت نشد.",
      },
    };
  }

  const warehouse = result.rows[0];

  if (
    user.role_code === "PROJECT_MANAGER" &&
    Number(user.project_id) !== Number(warehouse.project_id)
  ) {
    return {
      error: {
        status: 403,
        message: "این انبار خارج از محدوده پروژه شماست.",
      },
    };
  }

  if (
    ["CENTER_OPERATOR", "WAREHOUSE_OPERATOR", "SUPERVISOR"].includes(
      user.role_code
    ) &&
    Number(user.center_id) !== Number(warehouse.center_id)
  ) {
    return {
      error: {
        status: 403,
        message: "این انبار خارج از محدوده مرکز شماست.",
      },
    };
  }

  return { warehouse };
}

/**
 * Standard quantities for one meal period.
 *
 * lunch = lunch + lunch_type_2
 * dinner = dinner
 */
async function getDailyStandard(pool, warehouse, date, mealType) {
  if (!validMealType(mealType)) {
    throw new Error("وعده غذایی معتبر نیست.");
  }

  const result = await pool.query(
    `SELECT
       fd.id AS distribution_id,
       fd.meal_type,
       fd.food_id,
       f.food_name,
       fd.distributed_portions,
       fr.ingredient_id,
       i.ingredient_name,
       fr.standard_amount,
       fr.unit AS recipe_unit,
       wis.base_unit,
       wis.unit_status,
       wis.forecast_enabled,
       CASE
         WHEN fr.id IS NULL THEN NULL
         WHEN fr.unit = wis.base_unit THEN 1::numeric
         WHEN conv.id IS NOT NULL THEN conv.conversion_factor
         ELSE NULL
       END AS conversion_factor
     FROM food_distributions fd
     JOIN foods f
       ON f.id = fd.food_id
      AND f.project_id = fd.project_id
     LEFT JOIN food_recipes fr
       ON fr.food_id = fd.food_id
      AND fr.project_id = fd.project_id
     LEFT JOIN ingredients i
       ON i.id = fr.ingredient_id
      AND i.project_id = fd.project_id
     LEFT JOIN warehouse_ingredient_settings wis
       ON wis.ingredient_id = fr.ingredient_id
     LEFT JOIN warehouse_ingredient_unit_conversions conv
       ON conv.ingredient_id = fr.ingredient_id
      AND conv.unit_name = fr.unit
      AND conv.is_approved = true
     WHERE fd.project_id = $1
       AND fd.center_id = $2
       AND fd.distribution_date = $3
       AND fd.status = 'final'
       AND (
         ($4 = 'lunch' AND fd.meal_type IN ('lunch', 'lunch_type_2'))
         OR
         ($4 = 'dinner' AND fd.meal_type = 'dinner')
       )
       AND f.is_active = true
     ORDER BY f.food_name, i.ingredient_name`,
    [warehouse.project_id, warehouse.center_id, date, mealType]
  );

  const totals = new Map();
  const missingAnalysis = new Map();
  const missingConversions = new Map();

  for (const row of result.rows) {
    const portions = numberOf(row.distributed_portions);

    if (!row.ingredient_id) {
      missingAnalysis.set(`${row.food_id}`, {
        food_id: Number(row.food_id),
        food_name: row.food_name,
        reason: "برای این غذا هیچ ردیفی در آنالیز مواد اولیه ثبت نشده است.",
      });

      continue;
    }

    const standardAmount = numberOf(row.standard_amount);

    if (standardAmount <= 0) {
      missingAnalysis.set(
        `${row.food_id}:${row.ingredient_id}`,
        {
          food_id: Number(row.food_id),
          food_name: row.food_name,
          ingredient_id: Number(row.ingredient_id),
          ingredient_name: row.ingredient_name,
          reason: "مقدار در آنالیز وارد نشده است.",
        }
      );

      continue;
    }

    if (
      row.forecast_enabled !== true ||
      !row.base_unit ||
      row.unit_status !== "verified" ||
      row.conversion_factor == null
    ) {
      missingConversions.set(`${row.ingredient_id}`, {
        ingredient_id: Number(row.ingredient_id),
        ingredient_name: row.ingredient_name,
        recipe_unit: row.recipe_unit,
        base_unit: row.base_unit,
        reason:
          row.forecast_enabled !== true
            ? "محاسبه برای این ماده فعال نیست."
            : !row.base_unit
              ? "واحد پایه تعریف نشده است."
              : row.unit_status !== "verified"
                ? "واحد پایه هنوز تأیید نشده است."
                : "تبدیل واحد تأییدشده برای واحد آنالیز وجود ندارد.",
      });

      continue;
    }

    const ingredientId = Number(row.ingredient_id);

    const baseQuantity =
      portions *
      standardAmount *
      numberOf(row.conversion_factor);

    const current = totals.get(ingredientId) ?? {
      ingredient_id: ingredientId,
      ingredient_name: row.ingredient_name,
      base_unit: row.base_unit,
      standard_quantity: 0,
    };

    current.standard_quantity += baseQuantity;
    totals.set(ingredientId, current);
  }

  return {
    lines: [...totals.values()].sort((a, b) =>
      a.ingredient_name.localeCompare(b.ingredient_name, "fa")
    ),

    missing_analysis: [...missingAnalysis.values()],

    missing_conversions: [...missingConversions.values()],
  };
}

async function getPostedIssueTotals(
  pool,
  warehouseId,
  date,
  mealType
) {
  if (!validMealType(mealType)) {
    throw new Error("وعده غذایی معتبر نیست.");
  }

  const result = await pool.query(
    `SELECT
       wdi.ingredient_id,
       i.ingredient_name,
       wis.base_unit,
       SUM(wdi.base_quantity)::numeric AS actual_quantity
     FROM warehouse_documents wd
     JOIN warehouse_document_items wdi
       ON wdi.document_id = wd.id
     JOIN ingredients i
       ON i.id = wdi.ingredient_id
     LEFT JOIN warehouse_ingredient_settings wis
       ON wis.ingredient_id = wdi.ingredient_id
     WHERE wd.warehouse_id = $1
       AND wd.document_type = 'issue'
       AND wd.document_date = $2
       AND wd.meal_type = $3
       AND wd.status = 'posted'
     GROUP BY
       wdi.ingredient_id,
       i.ingredient_name,
       wis.base_unit
     ORDER BY i.ingredient_name`,
    [warehouseId, date, mealType]
  );

  return result.rows;
}

async function getUsableStock(pool, warehouseId) {
  const result = await pool.query(
    `SELECT
       t.ingredient_id,
       SUM(t.quantity_delta_base)::numeric AS available_stock
     FROM warehouse_transactions t
     LEFT JOIN warehouse_batches b
       ON b.id = t.batch_id
     WHERE t.warehouse_id = $1
       AND t.stock_status = 'available'
       AND (
         t.batch_id IS NULL
         OR (
           b.quality_status = 'approved'
           AND (
             b.expiry_date IS NULL
             OR b.expiry_date >= CURRENT_DATE
           )
         )
       )
     GROUP BY t.ingredient_id`,
    [warehouseId]
  );

  return new Map(
    result.rows.map((row) => [
      Number(row.ingredient_id),
      numberOf(row.available_stock),
    ])
  );
}

export async function registerOperationsRoutes(app, pool) {

  // -----------------------------------------------------
  // 1. Forecast based on finalized monthly meal plans
  // -----------------------------------------------------

  app.get("/api/operations/forecast", async (request, reply) => {
    try {
      const warehouseId = parseId(request.query?.warehouse_id);
      const from = request.query?.from;
      const to = request.query?.to;

      if (!warehouseId) {
        return sendError(reply, 400, "شناسه انبار معتبر نیست.");
      }

      if (!validDate(from) || !validDate(to) || from > to) {
        return sendError(reply, 400, "بازه تاریخ معتبر نیست.");
      }

      const access = await getAccessibleWarehouse(
        pool,
        request,
        warehouseId
      );

      if (access.error) {
        return sendError(
          reply,
          access.error.status,
          access.error.message
        );
      }

      const warehouse = access.warehouse;

      const recipeResult = await pool.query(
        `SELECT
           mpi.plan_date,
           f.id AS food_id,
           f.food_name,
           mpi.planned_portions,
           fr.ingredient_id,
           i.ingredient_name,
           fr.standard_amount,
           fr.unit AS recipe_unit,
           wis.base_unit,
           wis.unit_status,
           wis.forecast_enabled,
           CASE
             WHEN fr.id IS NULL THEN NULL
             WHEN fr.unit = wis.base_unit THEN 1::numeric
             WHEN conv.id IS NOT NULL THEN conv.conversion_factor
             ELSE NULL
           END AS conversion_factor
         FROM meal_plan_items mpi
         JOIN meal_plans mp
           ON mp.id = mpi.meal_plan_id
          AND mp.project_id = $1
          AND mp.center_id = $2
          AND mp.status = 'finalized'
         JOIN foods f
           ON f.id = mpi.food_id
          AND f.project_id = $1
          AND f.is_active = true
         LEFT JOIN food_recipes fr
           ON fr.food_id = f.id
          AND fr.project_id = $1
         LEFT JOIN ingredients i
           ON i.id = fr.ingredient_id
          AND i.project_id = $1
          AND i.is_active = true
         LEFT JOIN warehouse_ingredient_settings wis
           ON wis.ingredient_id = fr.ingredient_id
         LEFT JOIN warehouse_ingredient_unit_conversions conv
           ON conv.ingredient_id = fr.ingredient_id
          AND conv.unit_name = fr.unit
          AND conv.is_approved = true
         WHERE mpi.plan_date BETWEEN $3 AND $4
         ORDER BY
           mpi.plan_date,
           f.food_name,
           i.ingredient_name`,
        [
          warehouse.project_id,
          warehouse.center_id,
          from,
          to,
        ]
      );

      const required = new Map();
      const incomplete = new Map();

      for (const row of recipeResult.rows) {
        if (!row.ingredient_id) {
          incomplete.set(`food:${row.food_id}`, {
            food_id: Number(row.food_id),
            food_name: row.food_name,
            reason: "برای این غذا آنالیز مواد اولیه ثبت نشده است.",
          });

          continue;
        }

        const amount = numberOf(row.standard_amount);

        if (amount <= 0) {
          incomplete.set(
            `recipe:${row.food_id}:${row.ingredient_id}`,
            {
              food_id: Number(row.food_id),
              food_name: row.food_name,
              ingredient_id: Number(row.ingredient_id),
              ingredient_name: row.ingredient_name,
              reason: "مقدار در آنالیز وارد نشده است.",
            }
          );

          continue;
        }

        if (
          row.forecast_enabled !== true ||
          row.unit_status !== "verified" ||
          row.conversion_factor == null ||
          !row.base_unit
        ) {
          incomplete.set(`ingredient:${row.ingredient_id}`, {
            ingredient_id: Number(row.ingredient_id),
            ingredient_name: row.ingredient_name,
            reason:
              row.forecast_enabled !== true
                ? "پیش‌بینی برای این ماده فعال نیست."
                : row.unit_status !== "verified"
                  ? "واحد پایه تأیید نشده است."
                  : "تبدیل واحد تأییدشده وجود ندارد.",
          });

          continue;
        }

        const portions = numberOf(row.planned_portions);

        const quantity =
          portions *
          amount *
          numberOf(row.conversion_factor);

        const id = Number(row.ingredient_id);

        const current = required.get(id) ?? {
          ingredient_id: id,
          ingredient_name: row.ingredient_name,
          base_unit: row.base_unit,
          standard_quantity: 0,
        };

        current.standard_quantity += quantity;
        required.set(id, current);
      }

     
      const stock = await getUsableStock(pool, warehouse.id);

      const safetySettingsResult = await pool.query(
        `SELECT
           ingredient_id,
           COALESCE(safety_stock_percent, 5) AS safety_stock_percent
         FROM warehouse_reorder_settings
         WHERE warehouse_id = $1`,
        [warehouse.id]
      );

      const safetySettings = new Map(
        safetySettingsResult.rows.map((row) => [
          Number(row.ingredient_id),
          numberOf(row.safety_stock_percent),
        ])
      );

      const lines = [...required.values()]
        .sort((a, b) =>
          a.ingredient_name.localeCompare(b.ingredient_name, "fa")
        )
        .map((item) => {
          // محاسبه داخلی نیاز تأمین؛ درصد بافر به پاسخ نمایش داده نمی‌شود.
          const procurementRequirement =
            item.standard_quantity * 1.10;

          const available = stock.get(item.ingredient_id) ?? 0;
          const safetyPercent =
            safetySettings.get(item.ingredient_id) ?? 5;

          const reservedStock =
            available * safetyPercent / 100;

          const usableStock = Math.max(
            0,
            available - reservedStock
          );

          return {
            ...item,
            procurement_requirement: procurementRequirement,
            available_stock: available,
            usable_stock: usableStock,
            procurement_shortfall: Math.max(
              0,
              procurementRequirement - usableStock
            ),
          };
        });

      return {
        status: "success",
        warehouse,
        period: { from, to },
        count: lines.length,
        lines,
        incomplete_analysis: [...incomplete.values()],
      };

            ...item,
            safety_buffer_percent: 10,
            required_with_buffer: withBuffer,
            available_stock: available,
            procurement_shortfall: Math.max(
              0,
              withBuffer - available
            ),
          };
        });

      return {
        status: "success",
        warehouse,
        period: { from, to },
        safety_buffer_percent: 10,
        count: lines.length,
        lines,
        incomplete_analysis: [...incomplete.values()],
      };

    } catch (error) {
      request.log.error(error);

      return sendError(
        reply,
        500,
        "خطا در محاسبه پیش‌بینی نیاز مواد اولیه."
      );
    }
  });

  // -----------------------------------------------------
  // 2. Daily issue preparation
  // -----------------------------------------------------

  app.get(
    "/api/operations/daily-issue-preparation",
    async (request, reply) => {
      try {
        const warehouseId = parseId(
          request.query?.warehouse_id
        );

        const date = request.query?.date;
        const mealType = request.query?.meal_type;

        if (!warehouseId) {
          return sendError(
            reply,
            400,
            "شناسه انبار معتبر نیست."
          );
        }

        if (!validDate(date)) {
          return sendError(
            reply,
            400,
            "تاریخ معتبر نیست."
          );
        }

        if (!validMealType(mealType)) {
          return sendError(
            reply,
            400,
            "وعده غذایی باید ناهار یا شام باشد."
          );
        }

        const access = await getAccessibleWarehouse(
          pool,
          request,
          warehouseId
        );

        if (access.error) {
          return sendError(
            reply,
            access.error.status,
            access.error.message
          );
        }

        const standard = await getDailyStandard(
          pool,
          access.warehouse,
          date,
          mealType
        );

        const draftResult = await pool.query(
          `SELECT
             id,
             document_number,
             document_date,
             meal_type,
             status,
             description
           FROM warehouse_documents
           WHERE warehouse_id = $1
             AND document_type = 'issue'
             AND document_date = $2
             AND meal_type = $3
             AND status = 'draft'
           ORDER BY created_at DESC`,
          [warehouseId, date, mealType]
        );

        return {
          status: "success",
          warehouse: access.warehouse,
          date,
          meal_type: mealType,
          lines: standard.lines,
          missing_analysis: standard.missing_analysis,
          missing_conversions: standard.missing_conversions,
          existing_draft_documents: draftResult.rows,

          note:
            mealType === "lunch"
              ? "مقادیر استاندارد از توزیع‌های نهایی‌شده ناهار و ناهار نوع دوم محاسبه شده‌اند. این API فقط اطلاعات آماده‌سازی را می‌خواند و حواله‌ای ایجاد یا ثبت نمی‌کند."
              : "مقادیر استاندارد از توزیع‌های نهایی‌شده شام محاسبه شده‌اند. این API فقط اطلاعات آماده‌سازی را می‌خواند و حواله‌ای ایجاد یا ثبت نمی‌کند.",
        };

      } catch (error) {
        request.log.error(error);

        return sendError(
          reply,
          500,
          "خطا در آماده‌سازی حواله خروج روزانه."
        );
      }
    }
  );

  // -----------------------------------------------------
  // 3. Management consumption control
  // -----------------------------------------------------

  app.get(
    "/api/operations/consumption-control",
    async (request, reply) => {
      try {
        const warehouseId = parseId(
          request.query?.warehouse_id
        );

        const date = request.query?.date;
        const mealType = request.query?.meal_type;

        if (!warehouseId) {
          return sendError(
            reply,
            400,
            "شناسه انبار معتبر نیست."
          );
        }

        if (!validDate(date)) {
          return sendError(
            reply,
            400,
            "تاریخ معتبر نیست."
          );
        }

        if (!validMealType(mealType)) {
          return sendError(
            reply,
            400,
            "وعده غذایی باید ناهار یا شام باشد."
          );
        }

        if (
          request.user?.role_code === "WAREHOUSE_OPERATOR"
        ) {
          return sendError(
            reply,
            403,
            "گزارش کنترل مصرف در دسترس انباردار نیست."
          );
        }

        const access = await getAccessibleWarehouse(
          pool,
          request,
          warehouseId
        );

        if (access.error) {
          return sendError(
            reply,
            access.error.status,
            access.error.message
          );
        }

        const standard = await getDailyStandard(
          pool,
          access.warehouse,
          date,
          mealType
        );

        const actualRows = await getPostedIssueTotals(
          pool,
          warehouseId,
          date,
          mealType
        );

        const combined = new Map();

        for (const line of standard.lines) {
          combined.set(line.ingredient_id, {
            ingredient_id: line.ingredient_id,
            ingredient_name: line.ingredient_name,
            base_unit: line.base_unit,
            standard_quantity: line.standard_quantity,
            actual_quantity: 0,
          });
        }

        for (const actual of actualRows) {
          const id = Number(actual.ingredient_id);

          const current = combined.get(id) ?? {
            ingredient_id: id,
            ingredient_name: actual.ingredient_name,
            base_unit: actual.base_unit,
            standard_quantity: 0,
            actual_quantity: 0,
          };

          current.actual_quantity = numberOf(
            actual.actual_quantity
          );

          combined.set(id, current);
        }

        const lines = [...combined.values()]
          .sort((a, b) =>
            a.ingredient_name.localeCompare(b.ingredient_name, "fa")
          )
          .map((line) => {
            const difference =
              line.actual_quantity -
              line.standard_quantity;

            let status = "مطابق استاندارد";

            if (
              line.standard_quantity === 0 &&
              line.actual_quantity > 0
            ) {
              status = "خارج از برنامه";
            } else if (difference > 0.00005) {
              status = "اضافه‌مصرف - نیازمند تأیید ناظر";
            } else if (difference < -0.00005) {
              status = "صرفه‌جویی";
            }

            return {
              ...line,
              variance: difference,
              status,
            };
          });

        return {
          status: "success",
          warehouse: access.warehouse,
          date,
          meal_type: mealType,
          lines,
          missing_analysis: standard.missing_analysis,
          missing_conversions: standard.missing_conversions,

          note:
            "مصرف واقعی بر اساس حواله‌های خروج نهایی‌شده همان وعده محاسبه شده است. اقلام خارج از برنامه به‌عنوان اضافه‌مصرف استاندارد طبقه‌بندی نشده‌اند.",
        };

      } catch (error) {
        request.log.error(error);

        return sendError(
          reply,
          500,
          "خطا در محاسبه کنترل مصرف روزانه."
        );
      }
    }
  );
}
