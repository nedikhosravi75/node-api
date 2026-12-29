import { registerOperationsRoutes } from "./operations.routes.js";
import Fastify from "fastify";
import pg from "pg";
import { registerAuthRoutes } from "./auth.routes.js";
import { registerWarehouseRoutes } from "./warehouse.routes.js";
import cors from "@fastify/cors";

const { Pool } = pg;
const app = Fastify({ logger: true });

await app.register(cors, {
  origin: true,
  methods: ["GET", "POST", "PUT", "PATCH", "OPTIONS"],
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: false,
});

// ==========================================
// General helpers
// ==========================================

const parseId = (value) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

const sendError = (reply, statusCode, message) =>
  reply.code(statusCode).send({ status: "error", message });
// ==========================================
// Meal Plan access control
// ==========================================

const canAccessMealPlanCenter = async (request, projectId, centerId) => {
  const user = request.user;

  if (!user) return false;

  const role = user.role_code;

  const centerResult = await pool.query(
    `SELECT id, project_id
     FROM food_centers
     WHERE id = $1
       AND project_id = $2
       AND is_active = true`,
    [centerId, projectId]
  );

  if (!centerResult.rowCount) return false;

  if (role === "SYSTEM_ADMIN") {
    return true;
  }

  if (role === "PROJECT_MANAGER") {
    return Number(user.project_id) === projectId;
  }

  if (
    role === "CENTER_OPERATOR" ||
    role === "SUPERVISOR" ||
    role === "WAREHOUSE_OPERATOR"
  ) {
    return Number(user.center_id) === centerId;
  }

  return false;
};
// ==========================================
// Health check
// ==========================================

app.get("/health", async () => ({ status: "ok" }));

app.get("/", async () => ({
  message: "Atyieh Food Management API",
  status: "running",
}));

app.get("/api/db-check", async (request, reply) => {
  try {
    const result = await pool.query("SELECT NOW() AS database_time");
    return {
      status: "connected",
      database_time: result.rows[0].database_time,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Database connection failed");
  }
});
await registerAuthRoutes(app, pool);

// Authentication guard for protected API routes
app.addHook("preHandler", async (request, reply) => {
  if (request.method === "OPTIONS") return;

  const path = request.url.split("?")[0];

  const publicRoutes = [
    "/",
    "/health",
    "/api/db-check",
    "/api/auth/login",
  ];

  if (publicRoutes.includes(path)) return;

  if (!request.user) {
    return reply.code(401).send({
      status: "error",
      message: "برای استفاده از سامانه ابتدا وارد شوید."
    });
  }
});
await registerWarehouseRoutes(app, pool);
await registerOperationsRoutes(app, pool);
// ==========================================
// Projects
// ==========================================

app.get("/api/projects", async (request, reply) => {
  try {
    const result = await pool.query(
      `SELECT id, project_code, project_name, description, is_active
       FROM projects
       WHERE is_active = true
       ORDER BY id`
    );

    return {
      status: "success",
      count: result.rowCount,
      projects: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve projects");
  }
});

// ==========================================
// Food categories and subcategories
// ==========================================

app.get("/api/projects/:projectId/food-categories", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);
    if (!projectId) return sendError(reply, 400, "Invalid project ID");

    const projectResult = await pool.query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (!projectResult.rowCount) {
      return sendError(reply, 404, "Project not found");
    }

    const result = await pool.query(
      `SELECT id, project_id, category_code, category_name,
              description, is_active
       FROM food_categories
       WHERE project_id = $1 AND is_active = true
       ORDER BY category_code`,
      [projectId]
    );

    return {
      status: "success",
      project: projectResult.rows[0],
      count: result.rowCount,
      categories: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve food categories");
  }
});

app.get("/api/categories/:categoryId/subcategories", async (request, reply) => {
  try {
    const categoryId = parseId(request.params.categoryId);
    if (!categoryId) return sendError(reply, 400, "Invalid category ID");

    const categoryResult = await pool.query(
      `SELECT fc.id, fc.project_id, fc.category_code, fc.category_name
       FROM food_categories fc
       JOIN projects p ON p.id = fc.project_id
       WHERE fc.id = $1
         AND fc.is_active = true
         AND p.is_active = true`,
      [categoryId]
    );

    if (!categoryResult.rowCount) {
      return sendError(reply, 404, "Category not found");
    }

    const result = await pool.query(
      `SELECT id, category_id, subcategory_name, description, is_active
       FROM food_subcategories
       WHERE category_id = $1 AND is_active = true
       ORDER BY subcategory_name`,
      [categoryId]
    );

    return {
      status: "success",
      category: categoryResult.rows[0],
      count: result.rowCount,
      subcategories: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve food subcategories");
  }
});

// ==========================================
// Centers
// ==========================================

app.get("/api/projects/:projectId/centers", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);
    if (!projectId) return sendError(reply, 400, "Invalid project ID");

    const projectResult = await pool.query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (!projectResult.rowCount) {
      return sendError(reply, 404, "Project not found");
    }

    const result = await pool.query(
      `SELECT id, project_id, center_code, center_name,
              address, is_active, created_at
       FROM food_centers
       WHERE project_id = $1
       ORDER BY center_code`,
      [projectId]
    );

    return {
      status: "success",
      project: projectResult.rows[0],
      count: result.rowCount,
      centers: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve project centers");
  }
});

app.post("/api/projects/:projectId/centers", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);
    const { center_code, center_name, address } = request.body ?? {};

    if (!projectId) return sendError(reply, 400, "Invalid project ID");

    if (
      typeof center_code !== "string" || !center_code.trim() ||
      typeof center_name !== "string" || !center_name.trim()
    ) {
      return sendError(reply, 400, "Center code and name are required");
    }

    const project = await pool.query(
      "SELECT id FROM projects WHERE id = $1 AND is_active = true",
      [projectId]
    );

    if (!project.rowCount) return sendError(reply, 404, "Project not found");

    const result = await pool.query(
      `INSERT INTO food_centers
       (project_id, center_code, center_name, address, is_active)
       VALUES ($1, $2, $3, $4, true)
       RETURNING *`,
      [
        projectId,
        center_code.trim(),
        center_name.trim(),
        typeof address === "string" && address.trim() ? address.trim() : null,
      ]
    );

    return reply.code(201).send({
      status: "success",
      center: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23505") {
      return sendError(reply, 409, "This center code already exists in this project");
    }
    request.log.error(error);
    return sendError(reply, 500, "Could not create center");
  }
});

app.put("/api/centers/:centerId", async (request, reply) => {
  try {
    const centerId = parseId(request.params.centerId);
    const { center_code, center_name, address } = request.body ?? {};

    if (!centerId) return sendError(reply, 400, "Invalid center ID");

    if (
      typeof center_code !== "string" || !center_code.trim() ||
      typeof center_name !== "string" || !center_name.trim()
    ) {
      return sendError(reply, 400, "Center code and name are required");
    }

    const result = await pool.query(
      `UPDATE food_centers
       SET center_code = $1, center_name = $2, address = $3
       WHERE id = $4
       RETURNING *`,
      [
        center_code.trim(),
        center_name.trim(),
        typeof address === "string" && address.trim() ? address.trim() : null,
        centerId,
      ]
    );

    if (!result.rowCount) return sendError(reply, 404, "Center not found");

    return { status: "success", center: result.rows[0] };
  } catch (error) {
    if (error.code === "23505") {
      return sendError(reply, 409, "This center code already exists in this project");
    }
    request.log.error(error);
    return sendError(reply, 500, "Could not update center");
  }
});

app.patch("/api/centers/:centerId/status", async (request, reply) => {
  try {
    const centerId = parseId(request.params.centerId);
    const { is_active } = request.body ?? {};

    if (!centerId) return sendError(reply, 400, "Invalid center ID");
    if (typeof is_active !== "boolean") {
      return sendError(reply, 400, "is_active must be true or false");
    }

    const result = await pool.query(
      `UPDATE food_centers
       SET is_active = $1
       WHERE id = $2
       RETURNING *`,
      [is_active, centerId]
    );

    if (!result.rowCount) return sendError(reply, 404, "Center not found");

    return { status: "success", center: result.rows[0] };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not change center status");
  }
});

// ==========================================
// Ingredients - Get project ingredients
// ==========================================

app.get("/api/projects/:projectId/ingredients", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);

    if (!projectId) {
      return sendError(reply, 400, "Invalid project ID");
    }

    const projectResult = await pool.query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (!projectResult.rowCount) {
      return sendError(reply, 404, "Project not found");
    }

    const result = await pool.query(
      `SELECT
         id,
         project_id,
         ingredient_code,
         ingredient_name,
         unit,
         description,
         is_active
       FROM ingredients
       WHERE project_id = $1
         AND is_active = true
       ORDER BY ingredient_code`,
      [projectId]
    );

    return {
      status: "success",
      project: projectResult.rows[0],
      count: result.rowCount,
      ingredients: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve project ingredients");
  }
});

// ==========================================
// Foods
// ==========================================

app.get("/api/projects/:projectId/foods", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);
    if (!projectId) return sendError(reply, 400, "Invalid project ID");

    const projectResult = await pool.query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (!projectResult.rowCount) return sendError(reply, 404, "Project not found");

    const result = await pool.query(
      `SELECT
         f.id, f.project_id, f.food_code, f.food_name,
         f.description, f.is_active,
         fc.id AS category_id, fc.category_name,
         fs.id AS subcategory_id, fs.subcategory_name
       FROM foods f
       JOIN food_categories fc
         ON fc.id = f.category_id AND fc.project_id = f.project_id
       JOIN food_subcategories fs
         ON fs.id = f.subcategory_id AND fs.category_id = fc.id
       WHERE f.project_id = $1
       ORDER BY f.food_code`,
      [projectId]
    );

    return {
      status: "success",
      project: projectResult.rows[0],
      count: result.rowCount,
      foods: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve project foods");
  }
});

app.post("/api/projects/:projectId/foods", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);
    const {
      food_code, food_name, description, category_id, subcategory_id,
    } = request.body ?? {};

    if (!projectId) return sendError(reply, 400, "Invalid project ID");

    if (
      typeof food_code !== "string" || !food_code.trim() ||
      typeof food_name !== "string" || !food_name.trim()
    ) {
      return sendError(reply, 400, "Food code and name are required");
    }

    const categoryId = parseId(category_id);
    const subcategoryId = parseId(subcategory_id);

    if (!categoryId || !subcategoryId) {
      return sendError(reply, 400, "Valid category and subcategory are required");
    }

    const project = await pool.query(
      "SELECT id FROM projects WHERE id = $1 AND is_active = true",
      [projectId]
    );

    if (!project.rowCount) return sendError(reply, 404, "Project not found");

    const result = await pool.query(
      `INSERT INTO foods
       (project_id, food_code, food_name, description, category_id, subcategory_id, is_active)
       SELECT $1, $2, $3, $4, fc.id, fs.id, true
       FROM food_categories fc
       JOIN food_subcategories fs ON fs.category_id = fc.id
       WHERE fc.id = $5
         AND fc.project_id = $1
         AND fs.id = $6
       RETURNING *`,
      [
        projectId, food_code.trim(), food_name.trim(),
        typeof description === "string" && description.trim() ? description.trim() : null,
        categoryId, subcategoryId,
      ]
    );

    if (!result.rowCount) {
      return sendError(reply, 400, "Category or subcategory does not belong to this project");
    }

    return reply.code(201).send({ status: "success", food: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") {
      return sendError(reply, 409, "This food code already exists in this project");
    }
    request.log.error(error);
    return sendError(reply, 500, "Could not create food");
  }
});

app.put("/api/projects/:projectId/foods/:foodId", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);
    const foodId = parseId(request.params.foodId);
    const {
      food_code, food_name, description, category_id, subcategory_id,
    } = request.body ?? {};

    if (!projectId || !foodId) return sendError(reply, 400, "Invalid project or food ID");

    if (
      typeof food_code !== "string" || !food_code.trim() ||
      typeof food_name !== "string" || !food_name.trim()
    ) {
      return sendError(reply, 400, "Food code and name are required");
    }

    const categoryId = parseId(category_id);
    const subcategoryId = parseId(subcategory_id);

    if (!categoryId || !subcategoryId) {
      return sendError(reply, 400, "Valid category and subcategory are required");
    }

    const result = await pool.query(
      `UPDATE foods f
       SET food_code = $1,
           food_name = $2,
           description = $3,
           category_id = fc.id,
           subcategory_id = fs.id
       FROM food_categories fc
       JOIN food_subcategories fs ON fs.category_id = fc.id
       WHERE f.id = $4
         AND f.project_id = $7
         AND fc.id = $5
         AND fs.id = $6
         AND fc.project_id = f.project_id
       RETURNING f.*`,
      [
        food_code.trim(), food_name.trim(),
        typeof description === "string" && description.trim() ? description.trim() : null,
        foodId, categoryId, subcategoryId, projectId,
      ]
    );

    if (!result.rowCount) {
      return sendError(reply, 404, "Food not found or category is invalid");
    }

    return { status: "success", food: result.rows[0] };
  } catch (error) {
    if (error.code === "23505") {
      return sendError(reply, 409, "This food code already exists in this project");
    }
    request.log.error(error);
    return sendError(reply, 500, "Could not update food");
  }
});

app.patch("/api/projects/:projectId/foods/:foodId/status", async (request, reply) => {
  try {
    const projectId = parseId(request.params.projectId);
    const foodId = parseId(request.params.foodId);
    const { is_active } = request.body ?? {};

    if (!projectId || !foodId) return sendError(reply, 400, "Invalid project or food ID");
    if (typeof is_active !== "boolean") {
      return sendError(reply, 400, "is_active must be true or false");
    }

    const result = await pool.query(
      `UPDATE foods
       SET is_active = $1
       WHERE id = $2 AND project_id = $3
       RETURNING *`,
      [is_active, foodId, projectId]
    );

    if (!result.rowCount) return sendError(reply, 404, "Food not found in this project");

    return { status: "success", food: result.rows[0] };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not change food status");
  }
});

// ==========================================
// Bulk food import
// ==========================================

app.post("/api/projects/:projectId/foods/bulk", async (request, reply) => {
  const client = await pool.connect();

  try {
    const projectId = parseId(request.params.projectId);
    const { foods } = request.body ?? {};

    if (!projectId) return sendError(reply, 400, "Invalid project ID");

    if (!Array.isArray(foods) || foods.length === 0 || foods.length > 2000) {
      return sendError(reply, 400, "Foods must be a non-empty array with at most 2000 items");
    }

    const project = await client.query(
      "SELECT id FROM projects WHERE id = $1 AND is_active = true",
      [projectId]
    );

    if (!project.rowCount) return sendError(reply, 404, "Project not found");

    await client.query("BEGIN");

    const categoryResult = await client.query(
      `SELECT id, category_name
       FROM food_categories
       WHERE project_id = $1 AND is_active = true`,
      [projectId]
    );

    const subcategoryResult = await client.query(
      `SELECT id, category_id, subcategory_name
       FROM food_subcategories
       WHERE is_active = true`
    );

    const categoryMap = new Map(
      categoryResult.rows.map((item) => [item.category_name.trim(), item.id])
    );

    const subcategoryMap = new Map(
      subcategoryResult.rows.map((item) => [
        `${item.category_id}:${item.subcategory_name.trim()}`,
        item.id,
      ])
    );

    const seen = new Set();
    let inserted = 0;
    let updated = 0;

    for (const item of foods) {
      const code = String(item.code ?? "").trim();
      const name = String(item.name ?? "").trim();
      const group = String(item.group ?? "").trim();
      const subgroup = String(item.subgroup ?? "").trim();

      if (!code || !name || !group) {
        throw new Error("Every food requires code, name and group");
      }

      if (seen.has(code)) throw new Error(`Duplicate food code: ${code}`);
      seen.add(code);

      const categoryId = categoryMap.get(group);
      if (!categoryId) throw new Error(`Category not found or inactive: ${group}`);

      const subcategoryId = subgroup
        ? subcategoryMap.get(`${categoryId}:${subgroup}`)
        : null;

      if (subgroup && !subcategoryId) {
        throw new Error(`Subcategory not found or inactive: ${subgroup}`);
      }

      const result = await client.query(
        `INSERT INTO foods
         (project_id, food_code, food_name, category_id, subcategory_id, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         ON CONFLICT (project_id, food_code)
         DO UPDATE SET
           food_name = EXCLUDED.food_name,
           category_id = EXCLUDED.category_id,
           subcategory_id = EXCLUDED.subcategory_id
         RETURNING (xmax = 0) AS was_inserted`,
        [projectId, code, name, categoryId, subcategoryId]
      );

      if (result.rows[0].was_inserted) inserted++;
      else updated++;
    }

    await client.query("COMMIT");

    return { status: "success", inserted, updated, total: inserted + updated };
  } catch (error) {
    await client.query("ROLLBACK");
    request.log.error(error);
    return sendError(reply, 400, error.message || "Bulk import failed");
  } finally {
    client.release();
  }
});

// ==========================================
// Meal Plan helpers
// ==========================================

const mealPlanIsValidDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

const mealPlanGetJalaliParts = (dateString) => {
  const date = new Date(`${dateString}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone: "UTC",
  }).formatToParts(date);

  const get = (type) =>
    Number(parts.find((part) => part.type === type)?.value);

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
  };
};

const mealPlanValidateItems = (items, year, month) => {
  if (!Array.isArray(items)) {
    throw new Error("Items must be an array");
  }

  const seenSlots = new Set();

  for (const item of items) {
    if (!item || typeof item !== "object") {
      throw new Error("Invalid menu plan item");
    }

    if (!parseId(item.food_id)) {
      throw new Error("A valid food_id is required");
    }

    const slotNo = Number(item.slot_no);
    const portions = Number(item.planned_portions);

    if (![1, 2, 3].includes(slotNo)) {
      throw new Error("slot_no must be 1, 2 or 3");
    }

    if (!Number.isSafeInteger(portions) || portions < 0) {
      throw new Error("Invalid planned portions");
    }

    if (!mealPlanIsValidDate(item.plan_date)) {
      throw new Error("Invalid plan_date. Use YYYY-MM-DD");
    }

    const jalali = mealPlanGetJalaliParts(item.plan_date);

    if (
      jalali.year !== Number(year) ||
      jalali.month !== Number(month)
    ) {
      throw new Error(
        "An item date does not belong to the selected Jalali month"
      );
    }

    const allowedMealTypes = {
      1: ["lunch"],
      2: ["lunch_type_2"],
      3: ["dinner"],
    };

    if (!allowedMealTypes[slotNo].includes(item.meal_type)) {
      throw new Error("Invalid meal_type for the selected slot");
    }

    const key = `${item.plan_date}:${slotNo}`;

    if (seenSlots.has(key)) {
      throw new Error("Duplicate date and slot in menu plan");
    }

    seenSlots.add(key);
  }
};

const mealPlanReplaceItems = async (client, planId, projectId, items) => {
  await client.query(
    "DELETE FROM meal_plan_items WHERE meal_plan_id = $1",
    [planId]
  );

  for (const item of items) {
    const foodResult = await client.query(
      `SELECT id
       FROM foods
       WHERE id = $1
         AND project_id = $2
         AND is_active = true`,
      [item.food_id, projectId]
    );

    if (!foodResult.rowCount) {
      throw new Error(`Food ${item.food_id} does not belong to this project or is inactive`);
    }

    await client.query(
      `INSERT INTO meal_plan_items
       (meal_plan_id, plan_date, food_id, planned_portions,
        meal_type, description, slot_no)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        planId,
        item.plan_date,
        item.food_id,
        Number(item.planned_portions),
        item.meal_type,
        item.description || null,
        Number(item.slot_no),
      ]
    );
  }
};

// ==========================================
// Get menu plan
// ==========================================

app.get("/api/menu-plans", async (request, reply) => {
  const projectId = parseId(request.query.project_id);
  const centerId = parseId(request.query.center_id);
  const year = Number(request.query.year);
  const month = Number(request.query.month);
  const allowed = await canAccessMealPlanCenter(
    request,
    projectId,
    centerId
  );

  if (!allowed) {
    return sendError(reply, 403, "شما به این مرکز دسترسی ندارید");
  }
  if (
    !projectId || !centerId ||
    !Number.isSafeInteger(year) || year <= 0 ||
    !Number.isInteger(month) || month < 1 || month > 12
  ) {
    return sendError(reply, 400, "Invalid project_id, center_id, year or month");
  }

  try {
    const planResult = await pool.query(
      `SELECT *
       FROM meal_plans
       WHERE project_id = $1
         AND center_id = $2
         AND plan_year = $3
         AND plan_month = $4`,
      [projectId, centerId, year, month]
    );

    if (!planResult.rowCount) {
      return {
        status: "success",
        plan: null,
        items: [],
        correction: null,
        revisions: [],
      };
    }

    const plan = planResult.rows[0];

    const itemsResult = await pool.query(
      `SELECT
         mpi.id, mpi.plan_date, mpi.food_id,
         f.food_code, f.food_name,
         mpi.planned_portions, mpi.meal_type,
         mpi.description, mpi.slot_no
       FROM meal_plan_items mpi
       JOIN foods f ON f.id = mpi.food_id
       WHERE mpi.meal_plan_id = $1
       ORDER BY mpi.plan_date, mpi.slot_no`,
      [plan.id]
    );

    const correctionResult = await pool.query(
      `SELECT *
       FROM meal_plan_correction_requests
       WHERE meal_plan_id = $1
       ORDER BY requested_at DESC
       LIMIT 1`,
      [plan.id]
    );

    const revisionsResult = await pool.query(
      `SELECT id, revision_no, plan_version,
              correction_request_id, reason,
              requested_by, approved_by,
              finalized_by, created_at
       FROM meal_plan_revisions
       WHERE meal_plan_id = $1
       ORDER BY revision_no DESC`,
      [plan.id]
    );

    return {
      status: "success",
      plan,
      items: itemsResult.rows,
      correction: correctionResult.rows[0] || null,
      revisions: revisionsResult.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Failed to retrieve menu plan");
  }
});

// ==========================================
// Save menu plan draft / approved correction
// ==========================================

app.put("/api/menu-plans", async (request, reply) => {
  const {
    project_id,
    center_id,
    year,
    month,
    title,
    items,
    expected_version,
    correction_request_id,
  } = request.body || {};

  const projectId = parseId(project_id);
  const centerId = parseId(center_id);
  const jalaliYear = Number(year);
  const jalaliMonth = Number(month);

  if (
    !projectId || !centerId ||
    !Number.isSafeInteger(jalaliYear) || jalaliYear <= 0 ||
    !Number.isInteger(jalaliMonth) || jalaliMonth < 1 || jalaliMonth > 12 ||
    !Array.isArray(items)
  ) {
    return sendError(reply, 400, "Invalid menu plan data");
  }
  const allowed = await canAccessMealPlanCenter(
    request,
    projectId,
    centerId
  );

  if (!allowed) {
    return sendError(reply, 403, "شما به این مرکز دسترسی ندارید");
  }

  const allowedRoles = [
    "SYSTEM_ADMIN",
    "PROJECT_MANAGER",
    "CENTER_OPERATOR",
    "SUPERVISOR",
    "WAREHOUSE_OPERATOR",
  ];

  if (!allowedRoles.includes(request.user?.role_code)) {
    return sendError(reply, 403, "شما مجوز مدیریت برنامه غذایی را ندارید");
  }
  try {
    mealPlanValidateItems(items, jalaliYear, jalaliMonth);
  } catch (error) {
    return sendError(reply, 400, error.message);
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const centerResult = await client.query(
      `SELECT id
       FROM food_centers
       WHERE id = $1
         AND project_id = $2
         AND is_active = true`,
      [centerId, projectId]
    );

    if (!centerResult.rowCount) {
      throw new Error("Center does not belong to this project or is inactive");
    }

    // Find and lock the plan for this exact project, center and month.
    const existingResult = await client.query(
      `SELECT *
       FROM meal_plans
       WHERE project_id = $1
         AND center_id = $2
         AND plan_year = $3
         AND plan_month = $4
       FOR UPDATE`,
      [projectId, centerId, jalaliYear, jalaliMonth]
    );

      let planId;
    let newVersion;

    const userRole = request.user.role_code;

    if (!existingResult.rowCount) {
      if (correction_request_id || expected_version !== undefined && Number(expected_version) !== 0) {
        throw new Error("The requested plan does not exist");
      }

      const insertResult = await client.query(
        `INSERT INTO meal_plans
         (project_id, center_id, plan_year, plan_month, plan_title, status, version)
         VALUES ($1, $2, $3, $4, $5, 'draft', 1)
         RETURNING id, version`,
        [
          projectId,
          centerId,
          jalaliYear,
          jalaliMonth,
          typeof title === "string" ? title.trim() || null : null,
        ]
      );

      planId = insertResult.rows[0].id;
      newVersion = Number(insertResult.rows[0].version);
    } else {
      const plan = existingResult.rows[0];
            if (userRole === "WAREHOUSE_OPERATOR") {
        throw new Error("WAREHOUSE_OPERATOR_READ_ONLY");
      }
      planId = plan.id;

      if (Number(expected_version) !== Number(plan.version)) {
        throw new Error("VERSION_CONFLICT");
      }

      if (plan.status === "draft") {
        if (correction_request_id) {
          throw new Error("A correction request is not valid for a draft plan");
        }
      } else if (plan.status === "finalized") {
        const correctionId = parseId(correction_request_id);
        if (!correctionId) {
          throw new Error("Finalized plan requires an approved correction");
        }

        const correctionResult = await client.query(
          `SELECT *
           FROM meal_plan_correction_requests
           WHERE id = $1
             AND meal_plan_id = $2
             AND status = 'approved'
           FOR UPDATE`,
          [correctionId, planId]
        );

        if (!correctionResult.rowCount) {
          throw new Error("No approved correction request was found");
        }
      } else {
        throw new Error("Invalid plan status");
      }

      newVersion = Number(plan.version) + 1;

      await client.query(
        `UPDATE meal_plans
         SET plan_title = $1,
             version = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [
          typeof title === "string" ? title.trim() || null : plan.plan_title,
          newVersion,
          planId,
        ]
      );
    }

    await mealPlanReplaceItems(client, planId, projectId, items);

    await client.query("COMMIT");

    return {
      status: "success",
      message: "Menu plan saved successfully",
      plan_id: planId,
      version: newVersion,
      item_count: items.length,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.message === "WAREHOUSE_OPERATOR_READ_ONLY") {
      return sendError(
        reply,
        403,
        "انباردار فقط مجاز به ثبت اولیه برنامه غذایی است و امکان ویرایش برنامه ثبت‌شده را ندارد"
      );
    }
    if (error.message === "VERSION_CONFLICT") {
      return sendError(reply, 409, "The plan has changed. Please reload it before saving");
    }

    if (error.code === "23505") {
  return sendError(
    reply,
    409,
    "برای این مرکز و ماه، برنامه غذایی قبلاً ثبت شده است. صفحه را مجدداً بارگذاری کنید."
  );
}
    request.log.error(error);
    return sendError(reply, 400, error.message || "Failed to save menu plan");
  } finally {
    client.release();
  }
});

// ==========================================
// Finalize menu plan and create revision
// ==========================================


app.post("/api/menu-plans/:planId/finalize", async (request, reply) => {
  const planId = parseId(request.params.planId);
  const {
    expected_version,
    correction_request_id,
  } = request.body || {};

  if (!planId) {
    return sendError(reply, 400, "Valid planId is required");
  }

  const user = request.user;

  const allowedRoles = [
    "SYSTEM_ADMIN",
    "PROJECT_MANAGER",
    "CENTER_OPERATOR",
    "SUPERVISOR",
  ];

  if (!user || !allowedRoles.includes(user.role_code)) {
    return sendError(
      reply,
      403,
      "شما مجوز نهایی‌سازی برنامه غذایی را ندارید"
    );
  }

  const finalizedBy = String(user.full_name || "").trim();

  if (!finalizedBy || finalizedBy.length > 200) {
    return sendError(reply, 400, "Invalid authenticated user name");
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const planResult = await client.query(
      `SELECT *
       FROM meal_plans
       WHERE id = $1
       FOR UPDATE`,
      [planId]
    );

    if (!planResult.rowCount) {
      throw new Error("Menu plan not found");
    }

    const plan = planResult.rows[0];

    // Verify access to the plan's actual project and center.
    const allowed = await canAccessMealPlanCenter(
      request,
      Number(plan.project_id),
      Number(plan.center_id)
    );

    if (!allowed) {
      throw new Error("FORBIDDEN_PLAN_ACCESS");
    }

    if (Number(expected_version) !== Number(plan.version)) {
      throw new Error("VERSION_CONFLICT");
    }

    let correction = null;

    if (plan.status === "finalized") {
      const correctionId = parseId(correction_request_id);

      if (!correctionId) {
        throw new Error("An approved correction request is required");
      }

      const correctionResult = await client.query(
        `SELECT *
         FROM meal_plan_correction_requests
         WHERE id = $1
           AND meal_plan_id = $2
           AND status = 'approved'
         FOR UPDATE`,
        [correctionId, planId]
      );

      if (!correctionResult.rowCount) {
        throw new Error("Approved correction request not found");
      }

      correction = correctionResult.rows[0];
    } else if (plan.status !== "draft") {
      throw new Error("Invalid plan status");
    }

    const itemsResult = await client.query(
      `SELECT
         mpi.plan_date, mpi.food_id,
         f.food_code, f.food_name,
         mpi.planned_portions, mpi.meal_type,
         mpi.description, mpi.slot_no
       FROM meal_plan_items mpi
       JOIN foods f ON f.id = mpi.food_id
       WHERE mpi.meal_plan_id = $1
       ORDER BY mpi.plan_date, mpi.slot_no`,
      [planId]
    );

    if (!itemsResult.rowCount) {
      throw new Error("A plan must contain at least one food");
    }

    if (
      itemsResult.rows.some(
        (item) => Number(item.planned_portions) <= 0
      )
    ) {
      throw new Error("All planned portions must be greater than zero");
    }

    const newVersion = Number(plan.version) + 1;

    const revisionResult = await client.query(
      `SELECT COALESCE(MAX(revision_no), 0) + 1 AS next_revision
       FROM meal_plan_revisions
       WHERE meal_plan_id = $1`,
      [planId]
    );

    const revisionNo = Number(revisionResult.rows[0].next_revision);

    const snapshot = {
      plan: {
        id: plan.id,
        project_id: plan.project_id,
        center_id: plan.center_id,
        plan_year: plan.plan_year,
        plan_month: plan.plan_month,
        plan_title: plan.plan_title,
        version: newVersion,
        status: "finalized",
      },
      items: itemsResult.rows,
      finalized_at: new Date().toISOString(),
    };

    await client.query(
      `UPDATE meal_plans
       SET status = 'finalized',
           version = $1,
           updated_at = NOW()
       WHERE id = $2`,
      [newVersion, planId]
    );

    await client.query(
      `INSERT INTO meal_plan_revisions
       (meal_plan_id, revision_no, plan_version,
        correction_request_id, reason, requested_by,
        approved_by, finalized_by, snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        planId,
        revisionNo,
        newVersion,
        correction ? correction.id : null,
        correction ? correction.reason : "Initial finalization",
        correction ? correction.requested_by : null,
        correction ? correction.approved_by : null,
        finalizedBy,
        JSON.stringify(snapshot),
      ]
    );

    if (correction) {
      await client.query(
        `UPDATE meal_plan_correction_requests
         SET status = 'completed', completed_at = NOW()
         WHERE id = $1`,
        [correction.id]
      );
    }

    await client.query("COMMIT");

    return {
      status: "success",
      message: "Menu plan finalized successfully",
      plan_id: planId,
      version: newVersion,
      revision_no: revisionNo,
    };
  } catch (error) {
    await client.query("ROLLBACK");

    if (error.message === "VERSION_CONFLICT") {
      return sendError(
        reply,
        409,
        "The plan has changed. Please reload it before finalizing"
      );
    }

    if (error.message === "FORBIDDEN_PLAN_ACCESS") {
      return sendError(reply, 403, "شما به این برنامه غذایی دسترسی ندارید");
    }

    if (error.message === "Menu plan not found") {
      return sendError(reply, 404, error.message);
    }

    request.log.error(error);
    return sendError(reply, 400, error.message || "Failed to finalize menu plan");
  } finally {
    client.release();
  }
});

// ==========================================
// Create correction request
// ==========================================

app.post("/api/menu-plans/:planId/corrections", async (request, reply) => {
  const planId = parseId(request.params.planId);
  const { reason } = request.body || {};

  if (!planId || typeof reason !== "string" || !reason.trim()) {
    return sendError(reply, 400, "planId and reason are required");
  }

  if (reason.trim().length > 2000) {
    return sendError(reply, 400, "reason must not exceed 2000 characters");
  }

  const user = request.user;

  const allowedRoles = [
    "SYSTEM_ADMIN",
    "PROJECT_MANAGER",
    "CENTER_OPERATOR",
    "SUPERVISOR",
  ];

  if (!user || !allowedRoles.includes(user.role_code)) {
    return sendError(
      reply,
      403,
      "شما مجوز ثبت درخواست اصلاحیه را ندارید"
    );
  }

  const requestedBy = String(user.full_name || "").trim();

  if (!requestedBy || requestedBy.length > 200) {
    return sendError(reply, 400, "Invalid authenticated user name");
  }

  try {
    const planResult = await pool.query(
      `SELECT id, project_id, center_id, version, status
       FROM meal_plans
       WHERE id = $1`,
      [planId]
    );

    if (!planResult.rowCount) {
      return sendError(reply, 404, "Menu plan not found");
    }

    const plan = planResult.rows[0];

    const allowed = await canAccessMealPlanCenter(
      request,
      Number(plan.project_id),
      Number(plan.center_id)
    );

    if (!allowed) {
      return sendError(reply, 403, "شما به این برنامه غذایی دسترسی ندارید");
    }

    if (plan.status !== "finalized") {
      return sendError(
        reply,
        409,
        "Only finalized plans can have correction requests"
      );
    }

    const result = await pool.query(
      `INSERT INTO meal_plan_correction_requests
       (meal_plan_id, reason, requested_by, base_version)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [planId, reason.trim(), requestedBy, plan.version]
    );

    return reply.code(201).send({
      status: "success",
      correction: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23505") {
      return sendError(reply, 409, "A pending correction request already exists");
    }

    request.log.error(error);
    return sendError(reply, 500, "Could not create correction request");
  }
});
app.post(
  "/api/menu-plans/:planId/corrections/:correctionId/approve",
  async (request, reply) => {
    const planId = parseId(request.params.planId);
    const correctionId = parseId(request.params.correctionId);

    if (!planId || !correctionId) {
      return sendError(reply, 400, "Valid planId and correctionId are required");
    }

    const user = request.user;

    const allowedRoles = [
      "SYSTEM_ADMIN",
      "PROJECT_MANAGER",
      "CENTER_OPERATOR",
      "SUPERVISOR",
    ];

    if (!user || !allowedRoles.includes(user.role_code)) {
      return sendError(
        reply,
        403,
        "شما مجوز تأیید درخواست اصلاحیه را ندارید"
      );
    }

    const approvedBy = String(user.full_name || "").trim();

    if (!approvedBy || approvedBy.length > 200) {
      return sendError(reply, 400, "Invalid authenticated user name");
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const planResult = await client.query(
        `SELECT id, project_id, center_id, version, status
         FROM meal_plans
         WHERE id = $1
         FOR UPDATE`,
        [planId]
      );

      if (!planResult.rowCount) {
        throw new Error("Menu plan not found");
      }

      const plan = planResult.rows[0];

      const allowed = await canAccessMealPlanCenter(
        request,
        Number(plan.project_id),
        Number(plan.center_id)
      );

      if (!allowed) {
        throw new Error("FORBIDDEN_PLAN_ACCESS");
      }

      if (plan.status !== "finalized") {
        throw new Error("Finalized menu plan not found");
      }

      const correctionResult = await client.query(
        `SELECT *
         FROM meal_plan_correction_requests
         WHERE id = $1
           AND meal_plan_id = $2
           AND status = 'pending'
         FOR UPDATE`,
        [correctionId, planId]
      );

      if (!correctionResult.rowCount) {
        throw new Error("Pending correction request not found");
      }

      const correction = correctionResult.rows[0];

      if (Number(correction.base_version) !== Number(plan.version)) {
        throw new Error(
          "The plan has changed since the correction was requested"
        );
      }

      const result = await client.query(
        `UPDATE meal_plan_correction_requests
         SET status = 'approved',
             approved_by = $1,
             approved_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [approvedBy, correctionId]
      );

      await client.query("COMMIT");

      return {
        status: "success",
        correction: result.rows[0],
      };
    } catch (error) {
      await client.query("ROLLBACK");

      if (error.message === "FORBIDDEN_PLAN_ACCESS") {
        return sendError(reply, 403, "شما به این برنامه غذایی دسترسی ندارید");
      }

      if (error.message === "Menu plan not found") {
        return sendError(reply, 404, error.message);
      }

      request.log.error(error);
      return sendError(reply, 400, error.message || "Could not approve correction");
    } finally {
      client.release();
    }
  }
);

// ==========================================
// Reject correction request
// ==========================================


app.post(
  "/api/menu-plans/:planId/corrections/:correctionId/reject",
  async (request, reply) => {
    const planId = parseId(request.params.planId);
    const correctionId = parseId(request.params.correctionId);

    if (!planId || !correctionId) {
      return sendError(
        reply,
        400,
        "Valid planId and correctionId are required"
      );
    }

    const user = request.user;

    const allowedRoles = [
      "SYSTEM_ADMIN",
      "PROJECT_MANAGER",
      "CENTER_OPERATOR",
      "SUPERVISOR",
    ];

    if (!user || !allowedRoles.includes(user.role_code)) {
      return sendError(
        reply,
        403,
        "شما مجوز رد درخواست اصلاحیه را ندارید"
      );
    }

    const rejectedBy = String(user.full_name || "").trim();

    if (!rejectedBy || rejectedBy.length > 200) {
      return sendError(reply, 400, "Invalid authenticated user name");
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const planResult = await client.query(
        `SELECT id, project_id, center_id, status
         FROM meal_plans
         WHERE id = $1
         FOR UPDATE`,
        [planId]
      );

      if (!planResult.rowCount) {
        throw new Error("Menu plan not found");
      }

      const plan = planResult.rows[0];

      const allowed = await canAccessMealPlanCenter(
        request,
        Number(plan.project_id),
        Number(plan.center_id)
      );

      if (!allowed) {
        throw new Error("FORBIDDEN_PLAN_ACCESS");
      }

      if (plan.status !== "finalized") {
        throw new Error("Only finalized plans can have correction requests");
      }

      const correctionResult = await client.query(
        `SELECT id
         FROM meal_plan_correction_requests
         WHERE id = $1
           AND meal_plan_id = $2
           AND status = 'pending'
         FOR UPDATE`,
        [correctionId, planId]
      );

      if (!correctionResult.rowCount) {
        throw new Error("Pending correction request not found");
      }

      const result = await client.query(
        `UPDATE meal_plan_correction_requests
         SET status = 'rejected',
             rejected_by = $1,
             rejected_at = NOW()
         WHERE id = $2
           AND meal_plan_id = $3
           AND status = 'pending'
         RETURNING *`,
        [rejectedBy, correctionId, planId]
      );

      await client.query("COMMIT");

      return {
        status: "success",
        correction: result.rows[0],
      };
    } catch (error) {
      await client.query("ROLLBACK");

      if (error.message === "FORBIDDEN_PLAN_ACCESS") {
        return sendError(
          reply,
          403,
          "شما به این برنامه غذایی دسترسی ندارید"
        );
      }

      if (error.message === "Menu plan not found") {
        return sendError(reply, 404, error.message);
      }

      request.log.error(error);
      return sendError(
        reply,
        400,
        error.message || "Could not reject correction"
      );
    } finally {
      client.release();
    }
  }
);


// ==========================================
// Get menu plan revision history
// ==========================================


app.get("/api/menu-plans/:planId/revisions", async (request, reply) => {
  const planId = parseId(request.params.planId);

  if (!planId) {
    return sendError(reply, 400, "Invalid plan ID");
  }

  try {
    const planResult = await pool.query(
      `SELECT id, project_id, center_id
       FROM meal_plans
       WHERE id = $1`,
      [planId]
    );

    if (!planResult.rowCount) {
      return sendError(reply, 404, "Menu plan not found");
    }

    const plan = planResult.rows[0];

    const allowed = await canAccessMealPlanCenter(
      request,
      Number(plan.project_id),
      Number(plan.center_id)
    );

    if (!allowed) {
      return sendError(
        reply,
        403,
        "شما به سوابق این برنامه غذایی دسترسی ندارید"
      );
    }

    const result = await pool.query(
      `SELECT *
       FROM meal_plan_revisions
       WHERE meal_plan_id = $1
       ORDER BY revision_no DESC`,
      [planId]
    );

    return {
      status: "success",
      count: result.rowCount,
      revisions: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve plan revisions");
  }
});

// ==========================================
// Food Distributions - Save and Retrieve
// ==========================================

// Get daily food distribution records
app.get("/api/distributions", async (request, reply) => {
  const projectId = parseId(request.query.project_id);
  const centerId = parseId(request.query.center_id);
  const distributionDate = request.query.distribution_date;

  if (
    !projectId ||
    !centerId ||
    !mealPlanIsValidDate(distributionDate)
  ) {
    return sendError(reply, 400, "Valid project_id, center_id and distribution_date are required");
  }

  try {
    const result = await pool.query(
      `SELECT
         fd.id,
         fd.project_id,
         fd.center_id,
         fd.food_id,
         fd.distribution_date,
         fd.distributed_portions,
         fd.meal_type,
         fd.description,
         fd.registered_by,
         fd.status,
         fd.created_at,
         f.food_code,
         f.food_name
       FROM food_distributions fd
       JOIN foods f ON f.id = fd.food_id
       WHERE fd.project_id = $1
         AND fd.center_id = $2
         AND fd.distribution_date = $3
       ORDER BY fd.meal_type, f.food_code`,
      [projectId, centerId, distributionDate]
    );

    return {
      status: "success",
      count: result.rowCount,
      distributions: result.rows,
    };
  } catch (error) {
    request.log.error(error);
    return sendError(reply, 500, "Could not retrieve food distributions");
  }
});

// Save daily food distribution records
app.put("/api/distributions", async (request, reply) => {
  const {
    project_id,
    center_id,
    distribution_date,
    registered_by,
    status,
    items,
  } = request.body || {};

  const projectId = parseId(project_id);
  const centerId = parseId(center_id);
  const registeredBy =
    typeof registered_by === "string" ? registered_by.trim() : "";

  const distributionStatus = status || "draft";

  if (
    !projectId ||
    !centerId ||
    !mealPlanIsValidDate(distribution_date) ||
    !registeredBy ||
    registeredBy.length > 200 ||
    !["draft", "final"].includes(distributionStatus) ||
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 500
  ) {
    return sendError(reply, 400, "Invalid distribution data");
  }

  const allowedMealTypes = [
    "lunch",
    "lunch_type_2",
    "dinner",
  ];

  const seen = new Set();

  for (const item of items) {
    const foodId = parseId(item?.food_id);
    const portions = Number(item?.distributed_portions);

    if (!foodId) {
      return sendError(reply, 400, "A valid food_id is required");
    }

    if (!Number.isSafeInteger(portions) || portions <= 0) {
      return sendError(reply, 400, "Distributed portions must be a positive integer");
    }

    if (!allowedMealTypes.includes(item?.meal_type)) {
      return sendError(reply, 400, "Invalid meal_type");
    }

    const key = `${foodId}:${item.meal_type}`;

    if (seen.has(key)) {
      return sendError(reply, 400, "Duplicate food and meal type in distribution items");
    }

    seen.add(key);
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const projectResult = await client.query(
      `SELECT id
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (!projectResult.rowCount) {
      throw new Error("Project not found or inactive");
    }

    const centerResult = await client.query(
      `SELECT id
       FROM food_centers
       WHERE id = $1
         AND project_id = $2
         AND is_active = true`,
      [centerId, projectId]
    );

    if (!centerResult.rowCount) {
      throw new Error("Center does not belong to this project or is inactive");
    }

    // Lock saves for this center and date.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      [`distribution:${projectId}:${centerId}:${distribution_date}`]
    );

    // A finalized distribution cannot be changed.
    // Check ALL records for this project, center and date.
    const existingFinal = await client.query(
      `SELECT EXISTS (
         SELECT 1
         FROM food_distributions
         WHERE project_id = $1
           AND center_id = $2
           AND distribution_date = $3
           AND status = 'final'
       ) AS has_final`,
      [projectId, centerId, distribution_date]
    );

    if (existingFinal.rows[0].has_final) {
      throw new Error("This distribution is finalized and cannot be changed");
    }

    const savedItems = [];

    for (const item of items) {
      const foodId = parseId(item.food_id);
      const portions = Number(item.distributed_portions);

      const foodResult = await client.query(
        `SELECT id
         FROM foods
         WHERE id = $1
           AND project_id = $2
           AND is_active = true`,
        [foodId, projectId]
      );

      if (!foodResult.rowCount) {
        throw new Error(
          `Food ${foodId} does not belong to this project or is inactive`
        );
      }

      const description =
        typeof item.description === "string"
          ? item.description.trim() || null
          : null;

      const existingResult = await client.query(
        `SELECT id
         FROM food_distributions
         WHERE project_id = $1
           AND center_id = $2
           AND food_id = $3
           AND distribution_date = $4
           AND meal_type = $5
         FOR UPDATE`,
        [
          projectId,
          centerId,
          foodId,
          distribution_date,
          item.meal_type,
        ]
      );

      let result;

      if (existingResult.rowCount) {
        result = await client.query(
          `UPDATE food_distributions
           SET distributed_portions = $1,
               description = $2,
               registered_by = $3,
               status = $4
           WHERE id = $5
           RETURNING *`,
          [
            portions,
            description,
            registeredBy,
            distributionStatus,
            existingResult.rows[0].id,
          ]
        );
      } else {
        result = await client.query(
          `INSERT INTO food_distributions
           (
             project_id,
             center_id,
             food_id,
             distribution_date,
             distributed_portions,
             meal_type,
             description,
             registered_by,
             status
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING *`,
          [
            projectId,
            centerId,
            foodId,
            distribution_date,
            portions,
            item.meal_type,
            description,
            registeredBy,
            distributionStatus,
          ]
        );
      }

      savedItems.push(result.rows[0]);
    }

    await client.query("COMMIT");

    return {
      status: "success",
      message: "Food distributions saved successfully",
      count: savedItems.length,
      registered_by: registeredBy,
      status_value: distributionStatus,
      distributions: savedItems,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    request.log.error(error);
    return sendError(reply, 400, error.message || "Failed to save distributions");
  } finally {
    client.release();
  }
});

// ==========================================
// Start server
// ==========================================

const port = Number(process.env.PORT ?? 3000);

app.listen({ host: "0.0.0.0", port }).catch((error) => {
  app.log.error(error);
  process.exit(1);
});

// ==========================================
// Graceful shutdown
// ==========================================

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    await pool.end();
    await app.close();
    process.exit(0);
  });
}
