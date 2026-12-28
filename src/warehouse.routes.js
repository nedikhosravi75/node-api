/**
 * Atyieh Catering - Warehouse API module
 *
 * این فایل جدا از server.js است و APIهای قبلی را تغییر نمی‌دهد.
 *
 * اتصال به سرور اصلی:
 * import { registerWarehouseRoutes } from "./warehouse.routes.js";
 * await registerWarehouseRoutes(app, pool);
 *
 * نکته امنیتی:
 * تمام مسیرها به request.user احراز هویت‌شده نیاز دارند.
 * اطلاعات کاربر نباید از body یا query برای تعیین دسترسی دریافت شود.
 */

const DOCUMENT_TYPES = new Set([
  "opening",
  "receipt",
  "issue",
  "return",
  "adjustment_in",
  "adjustment_out",
  "transfer_in",
  "transfer_out"
]);

const IN_TYPES = new Set([
  "opening",
  "receipt",
  "return",
  "adjustment_in",
  "transfer_in"
]);

const OUT_TYPES = new Set([
  "issue",
  "adjustment_out",
  "transfer_out"
]);

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function rollbackIfNeeded(client, inTransaction) {
  if (!inTransaction) return;

  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    // خطای rollback نباید خطای اصلی را پنهان کند.
  }
}

function positiveId(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function positiveNumber(value, fieldName) {
  const n = Number(value);

  if (!Number.isFinite(n) || n <= 0) {
    throw httpError(
      400,
      `${fieldName} باید عددی بزرگ‌تر از صفر باشد.`
    );
  }

  return n;
}

function optionalText(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  return String(value).trim();
}

function requireUser(request) {
  const user = request.user;

  if (!user || !positiveId(user.id) || !user.role_code) {
    throw httpError(
      401,
      "برای استفاده از انبار ابتدا باید وارد سامانه شوید."
    );
  }

  return user;
}

function canManageAll(user) {
  return [
    "SYSTEM_ADMIN"
  ].includes(String(user.role_code).toUpperCase());
}

function canReadAll(user) {
  return canManageAll(user);
}

async function assertWarehouseAccess(
  client,
  user,
  warehouseId,
  operation = "read"
) {
  const result = await client.query(
    `SELECT id, project_id, center_id, is_active
       FROM warehouses
      WHERE id = $1`,
    [warehouseId]
  );

  if (!result.rowCount || !result.rows[0].is_active) {
    throw httpError(
      404,
      "انبار موردنظر پیدا نشد یا غیرفعال است."
    );
  }

  const warehouse = result.rows[0];
  const role = String(user.role_code).toUpperCase();

  if (
    ![
      "SYSTEM_ADMIN",
      "PROJECT_MANAGER",
      "WAREHOUSE_OPERATOR",
      "CENTER_OPERATOR",
      "SUPERVISOR"
    ].includes(role)
  ) {
    throw httpError(403, "نقش کاربری مجاز نیست.");
  }

  if (role === "SYSTEM_ADMIN") {
    return warehouse;
  }

  if (role === "PROJECT_MANAGER") {
    if (
      Number(user.project_id) !== Number(warehouse.project_id)
    ) {
      throw httpError(
        403,
        "به انبار این پروژه دسترسی ندارید."
      );
    }

    return warehouse;
  }

  if (
    [
      "WAREHOUSE_OPERATOR",
      "CENTER_OPERATOR",
      "SUPERVISOR"
    ].includes(role)
  ) {
    if (
      Number(user.center_id) !== Number(warehouse.center_id)
    ) {
      throw httpError(
        403,
        "فقط به انبار مرکز تخصیص‌یافته دسترسی دارید."
      );
    }

    if (
      operation === "finalize" &&
      role === "WAREHOUSE_OPERATOR"
    ) {
      throw httpError(
        403,
        "انباردار مجاز به نهایی‌سازی یا ابطال سند نیست."
      );
    }

    return warehouse;
  }

  throw httpError(
    403,
    "نقش کاربری اجازه دسترسی به انبار را ندارد."
  );
}

async function nextId(client, tableName) {
  const allowed = new Set([
    "warehouse_documents",
    "warehouse_document_items",
    "warehouse_transactions",
    "warehouse_batches"
  ]);

  if (!allowed.has(tableName)) {
    throw new Error("Invalid table for ID generation");
  }

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1))",
    [`atyieh:${tableName}:id`]
  );

  const result = await client.query(
    `SELECT COALESCE(MAX(id), 0) + 1 AS next_id
       FROM ${tableName}`
  );

  return Number(result.rows[0].next_id);
}

async function getIngredientSettings(client, ingredientId) {
  const result = await client.query(
    `SELECT ingredient_id, base_unit, unit_status
       FROM warehouse_ingredient_settings
      WHERE ingredient_id = $1`,
    [ingredientId]
  );

  if (!result.rowCount) {
    throw httpError(
      400,
      `تنظیمات واحد پایه ماده اولیه ${ingredientId} ثبت نشده است.`
    );
  }

  if (result.rows[0].unit_status !== "verified") {
    throw httpError(
      409,
      `واحد پایه ماده اولیه ${ingredientId} هنوز تأیید نشده است.`
    );
  }

  return result.rows[0];
}

async function resolveConversion(
  client,
  ingredientId,
  unitName,
  requestedFactor
) {
  const settings = await getIngredientSettings(
    client,
    ingredientId
  );

  if (unitName === settings.base_unit) {
    if (
      requestedFactor !== undefined &&
      Number(requestedFactor) !== 1
    ) {
      throw httpError(
        400,
        "ضریب واحد پایه باید دقیقاً ۱ باشد."
      );
    }

    return {
      baseUnit: settings.base_unit,
      factor: 1
    };
  }

  const result = await client.query(
    `SELECT conversion_factor
       FROM warehouse_ingredient_unit_conversions
      WHERE ingredient_id = $1
        AND unit_name = $2
        AND is_approved = TRUE`,
    [ingredientId, unitName]
  );

  if (!result.rowCount) {
    throw httpError(
      409,
      `تبدیل واحد «${unitName}» برای این ماده اولیه تأیید نشده است.`
    );
  }

  const approvedFactor = Number(
    result.rows[0].conversion_factor
  );

  if (
    requestedFactor !== undefined &&
    Math.abs(Number(requestedFactor) - approvedFactor) > 1e-9
  ) {
    throw httpError(
      409,
      "ضریب تبدیل ارسالی با ضریب تأییدشده سامانه مطابقت ندارد."
    );
  }

  return {
    baseUnit: settings.base_unit,
    factor: approvedFactor
  };
}

async function validateBatch(
  client,
  warehouseId,
  ingredientId,
  batchId
) {
  if (
    batchId === null ||
    batchId === undefined ||
    batchId === ""
  ) {
    return null;
  }

  const id = positiveId(batchId);

  if (!id) {
    throw httpError(400, "شناسه بچ معتبر نیست.");
  }

  const result = await client.query(
    `SELECT id, quality_status
       FROM warehouse_batches
      WHERE id = $1
        AND warehouse_id = $2
        AND ingredient_id = $3`,
    [id, warehouseId, ingredientId]
  );

  if (!result.rowCount) {
    throw httpError(
      400,
      "بچ انتخاب‌شده متعلق به این انبار یا این ماده اولیه نیست."
    );
  }

  return result.rows[0];
}

async function getAvailableBalance(
  client,
  warehouseId,
  ingredientId,
  batchId,
  stockStatus
) {
  const result = await client.query(
    `SELECT COALESCE(SUM(quantity_delta_base), 0) AS balance
       FROM warehouse_transactions
      WHERE warehouse_id = $1
        AND ingredient_id = $2
        AND batch_id IS NOT DISTINCT FROM $3
        AND stock_status = $4`,
    [warehouseId, ingredientId, batchId, stockStatus]
  );

  return Number(result.rows[0].balance);
}

export async function registerWarehouseRoutes(app, pool) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error(
      "registerWarehouseRoutes requires a PostgreSQL pool"
    );
  }

  // فهرست انبارهای مجاز برای کاربر
  app.get("/api/warehouses", async (request, reply) => {
    try {
      const user = requireUser(request);

      const rawProjectId = request.query?.project_id;
const rawCenterId = request.query?.center_id;

const projectId =
  rawProjectId === undefined || rawProjectId === ""
    ? null
    : positiveId(rawProjectId);

const centerId =
  rawCenterId === undefined || rawCenterId === ""
    ? null
    : positiveId(rawCenterId);

if (rawProjectId !== undefined && rawProjectId !== "" && !projectId) {
  throw httpError(400, "شناسه پروژه معتبر نیست.");
}

if (rawCenterId !== undefined && rawCenterId !== "" && !centerId) {
  throw httpError(400, "شناسه مرکز طبخ معتبر نیست.");
}

      let sql = `
        SELECT
          w.id,
          w.project_id,
          w.center_id,
          w.warehouse_code,
          w.warehouse_name,
          w.warehouse_type,
          w.is_active,
          p.project_name,
          c.center_name
        FROM warehouses w
        JOIN projects p ON p.id = w.project_id
        JOIN food_centers c ON c.id = w.center_id
        WHERE w.is_active = TRUE
      `;

      const params = [];
      const role = String(user.role_code).toUpperCase();

      if (
        ![
          "SYSTEM_ADMIN",
          "PROJECT_MANAGER",
          "WAREHOUSE_OPERATOR",
          "CENTER_OPERATOR",
          "SUPERVISOR"
        ].includes(role)
      ) {
        throw httpError(403, "نقش کاربری مجاز نیست.");
      }

      if (
        !canReadAll(user) &&
        role !== "PROJECT_MANAGER" &&
        ![
          "WAREHOUSE_OPERATOR",
          "CENTER_OPERATOR",
          "SUPERVISOR"
        ].includes(role)
      ) {
        throw httpError(
          403,
          "دسترسی به فهرست انبارها مجاز نیست."
        );
      }

      if (role === "PROJECT_MANAGER") {
        if (!positiveId(user.project_id)) {
          throw httpError(
            403,
            "پروژه‌ای برای این مدیر پروژه تخصیص داده نشده است."
          );
        }

        params.push(Number(user.project_id));
        sql += ` AND w.project_id = $${params.length}`;
      } else if (!canReadAll(user)) {
        if (!positiveId(user.center_id)) {
          throw httpError(
            403,
            "مرکزی برای این کاربر تخصیص داده نشده است."
          );
        }

        params.push(Number(user.center_id));
        sql += ` AND w.center_id = $${params.length}`;
      }

      if (projectId) {
        params.push(projectId);
        sql += ` AND w.project_id = $${params.length}`;
      }

      if (centerId) {
        params.push(centerId);
        sql += ` AND w.center_id = $${params.length}`;
      }

      sql += " ORDER BY p.project_name, c.center_name";

      const result = await pool.query(sql, params);

      return {
        status: "success",
        warehouses: result.rows
      };
    } catch (error) {
      return reply.code(error.statusCode || 500).send({
        status: "error",
        message: error.message || "خطا در دریافت انبارها"
      });
    }
  });
    // موجودی واقعی انبار
  app.get(
    "/api/warehouses/:warehouseId/stock",
    async (request, reply) => {
      const client = await pool.connect();

      try {
        const user = requireUser(request);
        const warehouseId = positiveId(
          request.params.warehouseId
        );

        if (!warehouseId) {
          throw httpError(400, "شناسه انبار معتبر نیست.");
        }

        await assertWarehouseAccess(
          client,
          user,
          warehouseId,
          "read"
        );

        const result = await client.query(
          `SELECT
             warehouse_id,
             warehouse_code,
             warehouse_name,
             center_id,
             center_name,
             ingredient_id,
             ingredient_code,
             ingredient_name,
             base_unit,
             batch_id,
             batch_number,
             expiry_date,
             supplier_name,
             physical_stock,
             available_stock,
             quarantine_stock
           FROM v_warehouse_stock_balances
           WHERE warehouse_id = $1
           ORDER BY
             ingredient_name,
             expiry_date NULLS LAST,
             batch_number`,
          [warehouseId]
        );

        return {
          status: "success",
          stock: result.rows
        };
      } catch (error) {
        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message || "خطا در دریافت موجودی"
        });
      } finally {
        client.release();
      }
    }
  );

  // فهرست اسناد انبار
  app.get(
    "/api/warehouses/:warehouseId/documents",
    async (request, reply) => {
      const client = await pool.connect();

      try {
        const user = requireUser(request);
        const warehouseId = positiveId(
          request.params.warehouseId
        );

        if (!warehouseId) {
          throw httpError(400, "شناسه انبار معتبر نیست.");
        }

        await assertWarehouseAccess(
          client,
          user,
          warehouseId,
          "read"
        );

        const result = await client.query(
          `SELECT
             d.id,
             d.warehouse_id,
             d.document_number,
             d.document_type,
             d.meal_type,
             d.document_date,
             
             d.status,
             d.distribution_id,
             d.reference_number,
             d.description,
             d.created_at,
             d.posted_at,
             COUNT(i.id)::int AS item_count
           FROM warehouse_documents d
           LEFT JOIN warehouse_document_items i
             ON i.document_id = d.id
           WHERE d.warehouse_id = $1
           GROUP BY d.id
           ORDER BY d.document_date DESC, d.id DESC
           LIMIT 500`,
          [warehouseId]
        );

        return {
          status: "success",
          documents: result.rows
        };
      } catch (error) {
        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message || "خطا در دریافت اسناد"
        });
      } finally {
        client.release();
      }
    }
  );

  // دریافت جزئیات یک سند
  app.get(
    "/api/warehouse-documents/:documentId",
    async (request, reply) => {
      const client = await pool.connect();

      try {
        const user = requireUser(request);
        const documentId = positiveId(
          request.params.documentId
        );

        if (!documentId) {
          throw httpError(400, "شناسه سند معتبر نیست.");
        }

        const docResult = await client.query(
          `SELECT *
             FROM warehouse_documents
            WHERE id = $1`,
          [documentId]
        );

        if (!docResult.rowCount) {
          throw httpError(404, "سند پیدا نشد.");
        }

        await assertWarehouseAccess(
          client,
          user,
          docResult.rows[0].warehouse_id,
          "read"
        );

        const items = await client.query(
          `SELECT
             i.*,
             g.ingredient_code,
             g.ingredient_name,
             s.base_unit
           FROM warehouse_document_items i
           JOIN ingredients g ON g.id = i.ingredient_id
           JOIN warehouse_ingredient_settings s
             ON s.ingredient_id = i.ingredient_id
           WHERE i.document_id = $1
           ORDER BY i.id`,
          [documentId]
        );

        return {
          status: "success",
          document: docResult.rows[0],
          items: items.rows
        };
      } catch (error) {
        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message || "خطا در دریافت سند"
        });
      } finally {
        client.release();
      }
    }
  );

 // ایجاد پیش‌نویس سند انبار
app.post(
  "/api/warehouses/:warehouseId/documents",
  async (request, reply) => {
    const client = await pool.connect();
    let inTransaction = false;

    try {
      const user = requireUser(request);
      const warehouseId = positiveId(
        request.params.warehouseId
      );

      if (!warehouseId) {
        throw httpError(400, "شناسه انبار معتبر نیست.");
      }

      await client.query("BEGIN");
      inTransaction = true;

      await assertWarehouseAccess(
        client,
        user,
        warehouseId,
        "draft"
      );

      const body = request.body || {};

      const documentType = String(
        body.document_type || ""
      ).trim();

      if (!DOCUMENT_TYPES.has(documentType)) {
        throw httpError(400, "نوع سند معتبر نیست.");
      }

      // تعیین وعده غذایی برای حواله خروج
      let mealType = null;

      if (documentType === "issue") {
        mealType = String(
          body.meal_type || ""
        ).trim().toLowerCase();

        if (!["lunch", "dinner"].includes(mealType)) {
          throw httpError(
            400,
            "برای حواله خروج، انتخاب وعده ناهار یا شام الزامی است."
          );
        }
      }

      const documentNumber = optionalText(
        body.document_number
      );

      if (!documentNumber) {
        throw httpError(400, "شماره سند الزامی است.");
      }

      const documentId = await nextId(
        client,
        "warehouse_documents"
      );

      const result = await client.query(
        `INSERT INTO warehouse_documents (
           id,
           warehouse_id,
           document_number,
           document_type,
           document_date,
           status,
           reference_number,
           description,
           meal_type
         )
         VALUES (
           $1,
           $2,
           $3,
           $4,
           COALESCE($5::date, CURRENT_DATE),
           'draft',
           $6,
           $7,
           $8
         )
         RETURNING *`,
        [
          documentId,
          warehouseId,
          documentNumber,
          documentType,
          body.document_date || null,
          optionalText(body.reference_number),
          optionalText(body.description),
          mealType
        ]
      );

      await client.query("COMMIT");
      inTransaction = false;

      return {
        status: "success",
        document: result.rows[0]
      };

    } catch (error) {
      await rollbackIfNeeded(client, inTransaction);

      const isMealDuplicate =
        error.code === "23505" &&
        error.constraint === "ux_warehouse_issue_daily_meal";

      return reply.code(
        error.statusCode ||
        (error.code === "23505" ? 409 : 500)
      ).send({
        status: "error",
        message: isMealDuplicate
          ? "برای این انبار، در این تاریخ، حواله این وعده قبلاً ثبت شده است."
          : error.code === "23505"
            ? "شماره سند در این انبار قبلاً ثبت شده است."
            : error.message || "خطا در ایجاد سند"
      });

    } finally {
      client.release();
    }
  }
);
  // افزودن قلم به سند پیش‌نویس
  app.post(
    "/api/warehouse-documents/:documentId/items",
    async (request, reply) => {
      const client = await pool.connect();
      let inTransaction = false;

      try {
        const user = requireUser(request);
        const documentId = positiveId(
          request.params.documentId
        );

        if (!documentId) {
          throw httpError(400, "شناسه سند معتبر نیست.");
        }

        await client.query("BEGIN");
        inTransaction = true;

        const docResult = await client.query(
          `SELECT *
             FROM warehouse_documents
            WHERE id = $1
            FOR UPDATE`,
          [documentId]
        );

        if (!docResult.rowCount) {
          throw httpError(404, "سند معتبر نیست.");
        }

        const document = docResult.rows[0];

        await assertWarehouseAccess(
          client,
          user,
          document.warehouse_id,
          "draft"
        );

        if (document.status !== "draft") {
          throw httpError(
            409,
            "فقط به سند پیش‌نویس می‌توان قلم اضافه کرد."
          );
        }

        const body = request.body || {};
        const ingredientId = positiveId(body.ingredient_id);

        if (!ingredientId) {
          throw httpError(400, "ماده اولیه معتبر نیست.");
        }

        const quantity = positiveNumber(
          body.quantity,
          "مقدار"
        );

        const unitName = optionalText(body.unit_name);

        if (!unitName) {
          throw httpError(400, "واحد کالا الزامی است.");
        }

        const ingredientResult = await client.query(
          `SELECT id
             FROM ingredients
            WHERE id = $1
              AND project_id = (
                SELECT project_id
                  FROM warehouses
                 WHERE id = $2
              )
              AND is_active = TRUE`,
          [ingredientId, document.warehouse_id]
        );

        if (!ingredientResult.rowCount) {
          throw httpError(
            400,
            "این ماده اولیه متعلق به پروژه انبار نیست."
          );
        }

        const conversion = await resolveConversion(
          client,
          ingredientId,
          unitName,
          body.conversion_factor
        );

        const baseQuantity = quantity * conversion.factor;

        if (
          !Number.isFinite(baseQuantity) ||
          baseQuantity <= 0
        ) {
          throw httpError(
            400,
            "مقدار پایه معتبر نیست."
          );
        }

        const batch = await validateBatch(
          client,
          document.warehouse_id,
          ingredientId,
          body.batch_id
        );

        if (
          OUT_TYPES.has(document.document_type) &&
          batch &&
          batch.quality_status !== "approved"
        ) {
          throw httpError(
            409,
            "از بچ تأییدنشده نمی‌توان حواله صادر کرد."
          );
        }

        const unitPrice =
          body.unit_price === undefined ||
          body.unit_price === null ||
          body.unit_price === ""
            ? null
            : Number(body.unit_price);

        if (
          unitPrice !== null &&
          (!Number.isFinite(unitPrice) || unitPrice < 0)
        ) {
          throw httpError(400, "قیمت واحد معتبر نیست.");
        }

        const itemId = await nextId(
          client,
          "warehouse_document_items"
        );

        const result = await client.query(
          `INSERT INTO warehouse_document_items (
             id,
             document_id,
             ingredient_id,
             batch_id,
             quantity,
             unit_name,
             conversion_factor,
             base_quantity,
             unit_price,
             description
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [
            itemId,
            documentId,
            ingredientId,
            batch ? batch.id : null,
            quantity,
            unitName,
            conversion.factor,
            baseQuantity,
            unitPrice,
            optionalText(body.description)
          ]
        );

        await client.query("COMMIT");
        inTransaction = false;

        return {
          status: "success",
          item: result.rows[0]
        };
      } catch (error) {
        await rollbackIfNeeded(client, inTransaction);

        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message ||
            "خطا در افزودن قلم سند"
        });
      } finally {
        client.release();
      }
    }
  );
    // نهایی‌سازی سند و ثبت گردش موجودی
  app.post(
    "/api/warehouse-documents/:documentId/post",
    async (request, reply) => {
      const client = await pool.connect();
      let inTransaction = false;

      try {
        const user = requireUser(request);
        const documentId = positiveId(
          request.params.documentId
        );

        if (!documentId) {
          throw httpError(400, "شناسه سند معتبر نیست.");
        }

        await client.query("BEGIN");
        inTransaction = true;

        const docResult = await client.query(
          `SELECT *
             FROM warehouse_documents
            WHERE id = $1
            FOR UPDATE`,
          [documentId]
        );

        if (!docResult.rowCount) {
          throw httpError(404, "سند پیدا نشد.");
        }

        const document = docResult.rows[0];

        await assertWarehouseAccess(
          client,
          user,
          document.warehouse_id,
          "finalize"
        );

        if (document.status !== "draft") {
          throw httpError(
            409,
            "این سند قبلاً نهایی شده یا قابل نهایی‌سازی نیست."
          );
        }

        // قفل انبار برای جلوگیری از ثبت هم‌زمان خروجی بیش از موجودی
        await client.query(
          `SELECT id
             FROM warehouses
            WHERE id = $1
            FOR UPDATE`,
          [document.warehouse_id]
        );

        const itemsResult = await client.query(
          `SELECT *
             FROM warehouse_document_items
            WHERE document_id = $1
            ORDER BY id
            FOR UPDATE`,
          [documentId]
        );

        const items = itemsResult.rows;

        if (!items.length) {
          throw httpError(
            400,
            "سند بدون قلم قابل نهایی‌سازی نیست."
          );
        }

        const direction = IN_TYPES.has(
          document.document_type
        ) ? 1 : -1;

        for (const item of items) {
          const baseQuantity = Number(item.base_quantity);

          if (
            !Number.isFinite(baseQuantity) ||
            baseQuantity <= 0
          ) {
            throw httpError(
              400,
              "مقدار پایه یکی از اقلام سند معتبر نیست."
            );
          }

          const batch = await validateBatch(
            client,
            document.warehouse_id,
            item.ingredient_id,
            item.batch_id
          );

          let stockStatus = "available";

          if (direction > 0) {
            if (
              batch &&
              batch.quality_status === "rejected"
            ) {
              throw httpError(
                409,
                "ثبت کالای دارای بچ ردشده مجاز نیست."
              );
            }

            if (
              batch &&
              batch.quality_status !== "approved"
            ) {
              stockStatus = "quarantine";
            }
          } else {
            stockStatus = "available";

            if (
              batch &&
              batch.quality_status !== "approved"
            ) {
              throw httpError(
                409,
                "خروج از بچ تأییدنشده مجاز نیست."
              );
            }

            const balance = await getAvailableBalance(
              client,
              document.warehouse_id,
              item.ingredient_id,
              item.batch_id,
              "available"
            );

            if (balance < baseQuantity) {
              throw httpError(
                409,
                `موجودی قابل مصرف ماده اولیه ${item.ingredient_id} کافی نیست. موجودی: ${balance}`
              );
            }
          }

          const transactionId = await nextId(
            client,
            "warehouse_transactions"
          );

          await client.query(
            `INSERT INTO warehouse_transactions (
               id,
               warehouse_id,
               document_id,
               document_item_id,
               ingredient_id,
               batch_id,
               transaction_type,
               stock_status,
               quantity_delta_base,
               description
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              transactionId,
              document.warehouse_id,
              documentId,
              item.id,
              item.ingredient_id,
              item.batch_id,
              document.document_type,
              stockStatus,
              direction * baseQuantity,
              item.description
            ]
          );
        }

        const posted = await client.query(
          `UPDATE warehouse_documents
              SET status = 'posted',
                  posted_at = NOW()
            WHERE id = $1
            RETURNING *`,
          [documentId]
        );

        await client.query("COMMIT");
        inTransaction = false;

        return {
          status: "success",
          message: "سند با موفقیت نهایی شد و گردش موجودی ثبت گردید.",
          document: posted.rows[0]
        };
      } catch (error) {
        await rollbackIfNeeded(client, inTransaction);

        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message ||
            "خطا در نهایی‌سازی سند"
        });
      } finally {
        client.release();
      }
    }
  );

  // ابطال سند پیش‌نویس
  app.post(
    "/api/warehouse-documents/:documentId/void",
    async (request, reply) => {
      const client = await pool.connect();
      let inTransaction = false;

      try {
        const user = requireUser(request);
        const documentId = positiveId(
          request.params.documentId
        );

        if (!documentId) {
          throw httpError(400, "شناسه سند معتبر نیست.");
        }

        await client.query("BEGIN");
        inTransaction = true;

        const result = await client.query(
          `SELECT *
             FROM warehouse_documents
            WHERE id = $1
            FOR UPDATE`,
          [documentId]
        );

        if (!result.rowCount) {
          throw httpError(404, "سند پیدا نشد.");
        }

        const document = result.rows[0];

        await assertWarehouseAccess(
          client,
          user,
          document.warehouse_id,
          "finalize"
        );

        if (document.status !== "draft") {
          throw httpError(
            409,
            "فقط سند پیش‌نویس قابل ابطال است."
          );
        }

        const updated = await client.query(
          `UPDATE warehouse_documents
              SET status = 'void'
            WHERE id = $1
            RETURNING *`,
          [documentId]
        );

        await client.query("COMMIT");
        inTransaction = false;

        return {
          status: "success",
          message: "پیش‌نویس سند با موفقیت باطل شد.",
          document: updated.rows[0]
        };
      } catch (error) {
        await rollbackIfNeeded(client, inTransaction);

        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message ||
            "خطا در ابطال سند"
        });
      } finally {
        client.release();
      }
    }
  );
    // دریافت تنظیمات نقطه سفارش مواد اولیه یک انبار
  app.get(
    "/api/warehouses/:warehouseId/reorder-settings",
    async (request, reply) => {
      const client = await pool.connect();

      try {
        const user = requireUser(request);
        const warehouseId = positiveId(
          request.params.warehouseId
        );

        if (!warehouseId) {
          throw httpError(400, "شناسه انبار معتبر نیست.");
        }

        await assertWarehouseAccess(
          client,
          user,
          warehouseId,
          "read"
        );

        const result = await client.query(
          `SELECT
             i.id AS ingredient_id,
             i.ingredient_code,
             i.ingredient_name,
             s.base_unit,
             s.unit_status,
             s.forecast_enabled,
             COALESCE(r.reorder_point, 0) AS reorder_point,
             COALESCE(r.safety_stock_percent, 5) AS safety_stock_percent
           FROM warehouses w
           JOIN ingredients i
             ON i.project_id = w.project_id
            AND i.is_active = TRUE
           LEFT JOIN warehouse_ingredient_settings s
             ON s.ingredient_id = i.id
           LEFT JOIN warehouse_reorder_settings r
             ON r.warehouse_id = w.id
            AND r.ingredient_id = i.id
           WHERE w.id = $1
           ORDER BY i.ingredient_name`,
          [warehouseId]
        );

        return {
          status: "success",
          warehouse_id: warehouseId,
          total: result.rowCount,
          settings: result.rows
        };
      } catch (error) {
        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message ||
            "خطا در دریافت تنظیمات نقطه سفارش"
        });
      } finally {
        client.release();
      }
    }
  );

  // ثبت و ویرایش گروهی نقطه سفارش مواد اولیه
  app.put(
    "/api/warehouses/:warehouseId/reorder-settings",
    async (request, reply) => {
      const client = await pool.connect();
      let inTransaction = false;

      try {
        const user = requireUser(request);
        const warehouseId = positiveId(
          request.params.warehouseId
        );

        if (!warehouseId) {
          throw httpError(400, "شناسه انبار معتبر نیست.");
        }

        const body = request.body || {};
        const settings = body.settings;

        if (!Array.isArray(settings) || settings.length === 0) {
          throw httpError(
            400,
            "فهرست تنظیمات برای ثبت ارسال نشده است."
          );
        }

        if (settings.length > 500) {
          throw httpError(
            400,
            "تعداد ردیف‌های ارسالی بیش از حد مجاز است."
          );
        }

        const normalized = settings.map((item) => {
          const ingredientId = positiveId(item.ingredient_id);

          if (
            item.reorder_point === null ||
            item.reorder_point === undefined ||
            String(item.reorder_point).trim() === "" ||
            item.safety_stock_percent === null ||
            item.safety_stock_percent === undefined ||
            String(item.safety_stock_percent).trim() === ""
          ) {
            throw httpError(
              400,
              "نقطه سفارش و درصد ذخیره احتیاطی باید مقدار داشته باشند."
            );
          }

          const reorderPoint = Number(item.reorder_point);
          const safetyPercent = Number(
            item.safety_stock_percent
          );

          if (!ingredientId) {
            throw httpError(
              400,
              "شناسه یکی از مواد اولیه معتبر نیست."
            );
          }

          if (
            !Number.isFinite(reorderPoint) ||
            reorderPoint < 0
          ) {
            throw httpError(
              400,
              `نقطه سفارش ماده ${ingredientId} معتبر نیست.`
            );
          }

          if (
            !Number.isFinite(safetyPercent) ||
            safetyPercent < 0 ||
            safetyPercent > 100
          ) {
            throw httpError(
              400,
              `درصد ذخیره احتیاطی ماده ${ingredientId} باید بین صفر تا ۱۰۰ باشد.`
            );
          }

          return {
            ingredientId,
            reorderPoint,
            safetyPercent
          };
        });

        const ingredientIds = normalized.map(
          (item) => item.ingredientId
        );

        if (
          new Set(ingredientIds).size !== ingredientIds.length
        ) {
          throw httpError(
            400,
            "یک ماده اولیه در فهرست ارسالی تکرار شده است."
          );
        }

        await client.query("BEGIN");
        inTransaction = true;

        await assertWarehouseAccess(
          client,
          user,
          warehouseId,
          "draft"
        );

        // کنترل تعلق مواد به پروژه انبار
        const validation = await client.query(
          `SELECT i.id
             FROM warehouses w
             JOIN ingredients i
               ON i.project_id = w.project_id
              AND i.is_active = TRUE
            WHERE w.id = $1
              AND i.id = ANY($2::bigint[])
            FOR UPDATE OF i`,
          [warehouseId, ingredientIds]
        );

        if (validation.rowCount !== normalized.length) {
          throw httpError(
            400,
            "یک یا چند ماده اولیه غیرفعال یا متعلق به پروژه این انبار نیستند."
          );
        }

        // ثبت نقطه سفارش برای همه مواد فعال مجاز است؛
        // اعتبار واحد پایه فقط هنگام محاسبات مصرف و پیش‌بینی کنترل می‌شود.

        const saved = [];

        for (const item of normalized) {
          const result = await client.query(
            `INSERT INTO warehouse_reorder_settings (
               warehouse_id,
               ingredient_id,
               reorder_point,
               safety_stock_percent
             )
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (warehouse_id, ingredient_id)
             DO UPDATE SET
               reorder_point = EXCLUDED.reorder_point,
               safety_stock_percent = EXCLUDED.safety_stock_percent,
               updated_at = NOW()
             RETURNING
               id,
               warehouse_id,
               ingredient_id,
               reorder_point,
               safety_stock_percent,
               updated_at`,
            [
              warehouseId,
              item.ingredientId,
              item.reorderPoint,
              item.safetyPercent
            ]
          );

          saved.push(result.rows[0]);
        }

        await client.query("COMMIT");
        inTransaction = false;

        return {
          status: "success",
          message: "تنظیمات نقطه سفارش با موفقیت ذخیره شد.",
          saved_count: saved.length,
          settings: saved
        };
      } catch (error) {
        await rollbackIfNeeded(client, inTransaction);

        return reply.code(
          error.statusCode ||
          (error.code === "23505" ? 409 : 500)
        ).send({
          status: "error",
          message: error.message ||
            "خطا در ثبت تنظیمات نقطه سفارش"
        });
      } finally {
        client.release();
      }
    }
  );

  // تبدیل واحدهای تأییدشده یک ماده اولیه
  app.get(
    "/api/warehouse-ingredients/:ingredientId/conversions",
    async (request, reply) => {
      const client = await pool.connect();

      try {
        const user = requireUser(request);
        const ingredientId = positiveId(
          request.params.ingredientId
        );

        if (!ingredientId) {
          throw httpError(
            400,
            "شناسه ماده اولیه معتبر نیست."
          );
        }

        const ingredient = await client.query(
          `SELECT project_id
             FROM ingredients
            WHERE id = $1
              AND is_active = TRUE`,
          [ingredientId]
        );

        if (!ingredient.rowCount) {
          throw httpError(
            404,
            "ماده اولیه پیدا نشد."
          );
        }

        const role = String(user.role_code).toUpperCase();

        if (
          ![
            "SYSTEM_ADMIN",
            "PROJECT_MANAGER",
            "WAREHOUSE_OPERATOR",
            "CENTER_OPERATOR",
            "SUPERVISOR"
          ].includes(role)
        ) {
          throw httpError(403, "نقش کاربری مجاز نیست.");
        }

        if (
          role === "PROJECT_MANAGER" &&
          Number(user.project_id) !==
            Number(ingredient.rows[0].project_id)
        ) {
          throw httpError(
            403,
            "به این ماده اولیه دسترسی ندارید."
          );
        }

        if (
          [
            "WAREHOUSE_OPERATOR",
            "CENTER_OPERATOR",
            "SUPERVISOR"
          ].includes(role)
        ) {
          const access = await client.query(
            `SELECT 1
               FROM warehouses
              WHERE project_id = $1
                AND center_id = $2
                AND is_active = TRUE`,
            [
              ingredient.rows[0].project_id,
              user.center_id
            ]
          );

          if (!access.rowCount) {
            throw httpError(
              403,
              "به این ماده اولیه دسترسی ندارید."
            );
          }
        }

        const settings = await getIngredientSettings(
          client,
          ingredientId
        );

        const conversions = await client.query(
          `SELECT
             id,
             ingredient_id,
             unit_name,
             conversion_factor,
             conversion_source,
             approved_at
           FROM warehouse_ingredient_unit_conversions
           WHERE ingredient_id = $1
             AND is_approved = TRUE
           ORDER BY unit_name`,
          [ingredientId]
        );

        return {
          status: "success",
          base_unit: settings.base_unit,
          conversions: conversions.rows
        };
      } catch (error) {
        return reply.code(error.statusCode || 500).send({
          status: "error",
          message: error.message ||
            "خطا در دریافت تبدیل واحدها"
        });
      } finally {
        client.release();
      }
    }
  );
}
