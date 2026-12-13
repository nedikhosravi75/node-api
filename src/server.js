
import Fastify from "fastify";
import pg from "pg";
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

// Health check
app.get("/health", async () => ({ status: "ok" }));

app.get("/", async () => ({
  message: "Atyieh Food Management API",
  status: "running",
}));

// Database connection check
app.get("/api/db-check", async (request, reply) => {
  try {
    const result = await pool.query("SELECT NOW() AS database_time");

    return {
      status: "connected",
      database_time: result.rows[0].database_time,
    };
  } catch (error) {
    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Database connection failed",
    });
  }
});

// Get all active projects
app.get("/api/projects", async (request, reply) => {
  try {
    const result = await pool.query(
      `SELECT
         id,
         project_code,
         project_name,
         description,
         is_active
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
    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not retrieve projects",
    });
  }
});

// Get active food categories by project ID
app.get("/api/projects/:projectId/food-categories", async (request, reply) => {
  try {
    const projectId = Number(request.params.projectId);

    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid project ID",
      });
    }

    const projectResult = await pool.query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (projectResult.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Project not found",
      });
    }

    const result = await pool.query(
      `SELECT
         id,
         project_id,
         category_code,
         category_name,
         description,
         is_active
       FROM food_categories
       WHERE project_id = $1
         AND is_active = true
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
    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not retrieve food categories",
    });
  }
});

// Get active subcategories by category ID
app.get("/api/categories/:categoryId/subcategories", async (request, reply) => {
  try {
    const categoryId = Number(request.params.categoryId);

    if (!Number.isSafeInteger(categoryId) || categoryId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid category ID",
      });
    }

    const categoryResult = await pool.query(
      `SELECT
         fc.id,
         fc.project_id,
         fc.category_code,
         fc.category_name
       FROM food_categories fc
       JOIN projects p ON p.id = fc.project_id
       WHERE fc.id = $1
         AND fc.is_active = true
         AND p.is_active = true`,
      [categoryId]
    );

    if (categoryResult.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Category not found",
      });
    }

    const result = await pool.query(
      `SELECT
         id,
         category_id,
         subcategory_name,
         description,
         is_active
       FROM food_subcategories
       WHERE category_id = $1
         AND is_active = true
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
    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not retrieve food subcategories",
    });
  }
});
// Get centers by project ID
app.get("/api/projects/:projectId/centers", async (request, reply) => {
  try {
    const projectId = Number(request.params.projectId);

    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid project ID",
      });
    }

    const projectResult = await pool.query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (projectResult.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Project not found",
      });
    }

    const result = await pool.query(
      `SELECT
         id,
         project_id,
         center_code,
         center_name,
         address,
         is_active,
         created_at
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
    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not retrieve project centers",
    });
  }
});

// Create a new center
app.post("/api/projects/:projectId/centers", async (request, reply) => {
  try {
    const projectId = Number(request.params.projectId);
    const { center_code, center_name, address } = request.body ?? {};

    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid project ID",
      });
    }

    if (
      typeof center_code !== "string" ||
      !center_code.trim() ||
      typeof center_name !== "string" ||
      !center_name.trim()
    ) {
      return reply.code(400).send({
        status: "error",
        message: "Center code and name are required",
      });
    }

    const project = await pool.query(
      "SELECT id FROM projects WHERE id = $1 AND is_active = true",
      [projectId]
    );

    if (project.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Project not found",
      });
    }

    const result = await pool.query(
      `INSERT INTO food_centers
       (project_id, center_code, center_name, address, is_active)
       VALUES ($1, $2, $3, $4, true)
       RETURNING *`,
      [
        projectId,
        center_code.trim(),
        center_name.trim(),
        typeof address === "string" && address.trim()
          ? address.trim()
          : null,
      ]
    );

    return reply.code(201).send({
      status: "success",
      center: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23505") {
      return reply.code(409).send({
        status: "error",
        message: "This center code already exists in this project",
      });
    }

    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not create center",
    });
  }
});

// Update an existing center
app.put("/api/centers/:centerId", async (request, reply) => {
  try {
    const centerId = Number(request.params.centerId);
    const { center_code, center_name, address } = request.body ?? {};

    if (!Number.isSafeInteger(centerId) || centerId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid center ID",
      });
    }

    if (
      typeof center_code !== "string" ||
      !center_code.trim() ||
      typeof center_name !== "string" ||
      !center_name.trim()
    ) {
      return reply.code(400).send({
        status: "error",
        message: "Center code and name are required",
      });
    }

    const result = await pool.query(
      `UPDATE food_centers
       SET center_code = $1,
           center_name = $2,
           address = $3
       WHERE id = $4
       RETURNING *`,
      [
        center_code.trim(),
        center_name.trim(),
        typeof address === "string" && address.trim()
          ? address.trim()
          : null,
        centerId,
      ]
    );

    if (result.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Center not found",
      });
    }

    return {
      status: "success",
      center: result.rows[0],
    };
  } catch (error) {
    if (error.code === "23505") {
      return reply.code(409).send({
        status: "error",
        message: "This center code already exists in this project",
      });
    }

    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not update center",
    });
  }
});

// Change center active status
app.patch("/api/centers/:centerId/status", async (request, reply) => {
  try {
    const centerId = Number(request.params.centerId);
    const { is_active } = request.body ?? {};

    if (!Number.isSafeInteger(centerId) || centerId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid center ID",
      });
    }

    if (typeof is_active !== "boolean") {
      return reply.code(400).send({
        status: "error",
        message: "is_active must be true or false",
      });
    }

    const result = await pool.query(
      `UPDATE food_centers
       SET is_active = $1
       WHERE id = $2
       RETURNING *`,
      [is_active, centerId]
    );

    if (result.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Center not found",
      });
    }

    return {
      status: "success",
      center: result.rows[0],
    };
  } catch (error) {
    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not change center status",
    });
  }
});

// Get foods by project ID
app.get("/api/projects/:projectId/foods", async (request, reply) => {
  try {
    const projectId = Number(request.params.projectId);

    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid project ID",
      });
    }

    const projectResult = await pool.query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE id = $1 AND is_active = true`,
      [projectId]
    );

    if (projectResult.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Project not found",
      });
    }

    const result = await pool.query(
      `SELECT
         f.id,
         f.project_id,
         f.food_code,
         f.food_name,
         f.description,
         f.is_active,
         fc.id AS category_id,
         fc.category_name,
         fs.id AS subcategory_id,
         fs.subcategory_name
       FROM foods f
       JOIN food_categories fc
         ON fc.id = f.category_id
        AND fc.project_id = f.project_id
       JOIN food_subcategories fs
         ON fs.id = f.subcategory_id
        AND fs.category_id = fc.id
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
    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not retrieve project foods",
    });
  }
});

// Create a new food
app.post("/api/projects/:projectId/foods", async (request, reply) => {
  try {
    const projectId = Number(request.params.projectId);

    const {
      food_code,
      food_name,
      description,
      category_id,
      subcategory_id,
    } = request.body ?? {};

    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid project ID",
      });
    }

    if (
      typeof food_code !== "string" ||
      !food_code.trim() ||
      typeof food_name !== "string" ||
      !food_name.trim()
    ) {
      return reply.code(400).send({
        status: "error",
        message: "Food code and name are required",
      });
    }

    const categoryId = Number(category_id);
    const subcategoryId = Number(subcategory_id);

    if (
      !Number.isSafeInteger(categoryId) || categoryId <= 0 ||
      !Number.isSafeInteger(subcategoryId) || subcategoryId <= 0
    ) {
      return reply.code(400).send({
        status: "error",
        message: "Valid category and subcategory are required",
      });
    }

    const project = await pool.query(
      "SELECT id FROM projects WHERE id = $1 AND is_active = true",
      [projectId]
    );

    if (project.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Project not found",
      });
    }

    const result = await pool.query(
      `INSERT INTO foods
       (project_id, food_code, food_name, description, category_id, subcategory_id, is_active)
       SELECT $1, $2, $3, $4, fc.id, fs.id, true
       FROM food_categories fc
       JOIN food_subcategories fs
         ON fs.category_id = fc.id
       WHERE fc.id = $5
         AND fc.project_id = $1
         AND fs.id = $6
       RETURNING *`,
      [
        projectId,
        food_code.trim(),
        food_name.trim(),
        typeof description === "string" && description.trim()
          ? description.trim()
          : null,
        categoryId,
        subcategoryId,
      ]
    );

    if (result.rowCount === 0) {
      return reply.code(400).send({
        status: "error",
        message: "Category or subcategory does not belong to this project",
      });
    }

    return reply.code(201).send({
      status: "success",
      food: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23505") {
      return reply.code(409).send({
        status: "error",
        message: "This food code already exists in this project",
      });
    }

    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not create food",
    });
  }
});

// Update an existing food
app.put("/api/projects/:projectId/foods/:foodId", async (request, reply) => {
  try {
    const foodId = Number(request.params.foodId);
    const projectId = Number(request.params.projectId);

    const {
      food_code,
      food_name,
      description,
      category_id,
      subcategory_id,
    } = request.body ?? {};

    if (!Number.isSafeInteger(foodId) || foodId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid food ID",
      });
    }

    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid project ID",
      });
    }

    if (
      typeof food_code !== "string" ||
      !food_code.trim() ||
      typeof food_name !== "string" ||
      !food_name.trim()
    ) {
      return reply.code(400).send({
        status: "error",
        message: "Food code and name are required",
      });
    }

    const categoryId = Number(category_id);
    const subcategoryId = Number(subcategory_id);

    if (
      !Number.isSafeInteger(categoryId) || categoryId <= 0 ||
      !Number.isSafeInteger(subcategoryId) || subcategoryId <= 0
    ) {
      return reply.code(400).send({
        status: "error",
        message: "Valid category and subcategory are required",
      });
    }

    const result = await pool.query(
      `UPDATE foods f
       SET food_code = $1,
           food_name = $2,
           description = $3,
           category_id = fc.id,
           subcategory_id = fs.id
       FROM food_categories fc
       JOIN food_subcategories fs
         ON fs.category_id = fc.id
       WHERE f.id = $4
         AND f.project_id = $7
         AND fc.id = $5
         AND fs.id = $6
         AND fc.project_id = f.project_id
       RETURNING f.*`,
      [
        food_code.trim(),
        food_name.trim(),
        typeof description === "string" && description.trim()
          ? description.trim()
          : null,
        foodId,
        categoryId,
        subcategoryId,
        projectId,
      ]
    );

    if (result.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Food not found or category is invalid",
      });
    }

    return {
      status: "success",
      food: result.rows[0],
    };
  } catch (error) {
    if (error.code === "23505") {
      return reply.code(409).send({
        status: "error",
        message: "This food code already exists in this project",
      });
    }

    app.log.error(error);

    return reply.code(500).send({
      status: "error",
      message: "Could not update food",
    });
  }
});

// Change food active status
app.patch(
  "/api/projects/:projectId/foods/:foodId/status",
  async (request, reply) => {
    try {
      const foodId = Number(request.params.foodId);
      const projectId = Number(request.params.projectId);
      const { is_active } = request.body ?? {};

      if (!Number.isSafeInteger(foodId) || foodId <= 0) {
        return reply.code(400).send({
          status: "error",
          message: "Invalid food ID",
        });
      }

      if (!Number.isSafeInteger(projectId) || projectId <= 0) {
        return reply.code(400).send({
          status: "error",
          message: "Invalid project ID",
        });
      }

      if (typeof is_active !== "boolean") {
        return reply.code(400).send({
          status: "error",
          message: "is_active must be true or false",
        });
      }

      const result = await pool.query(
        `UPDATE foods
         SET is_active = $1
         WHERE id = $2
           AND project_id = $3
         RETURNING *`,
        [is_active, foodId, projectId]
      );

      if (result.rowCount === 0) {
        return reply.code(404).send({
          status: "error",
          message: "Food not found in this project",
        });
      }

      return {
        status: "success",
        food: result.rows[0],
      };
    } catch (error) {
      app.log.error(error);

      return reply.code(500).send({
        status: "error",
        message: "Could not change food status",
      });
    }
  }
);

// Bulk import and update foods
app.post("/api/projects/:projectId/foods/bulk", async (request, reply) => {
  const client = await pool.connect();

  try {
    const projectId = Number(request.params.projectId);
    const { foods } = request.body ?? {};

    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return reply.code(400).send({
        status: "error",
        message: "Invalid project ID",
      });
    }

    if (!Array.isArray(foods) || foods.length === 0 || foods.length > 2000) {
      return reply.code(400).send({
        status: "error",
        message: "Foods must be a non-empty array with at most 2000 items",
      });
    }

    const project = await client.query(
      "SELECT id FROM projects WHERE id = $1 AND is_active = true",
      [projectId]
    );

    if (project.rowCount === 0) {
      return reply.code(404).send({
        status: "error",
        message: "Project not found",
      });
    }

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
       WHERE is_active = true`,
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

      if (seen.has(code)) {
        throw new Error(`Duplicate food code in uploaded file: ${code}`);
      }

      seen.add(code);

      const categoryId = categoryMap.get(group);

      if (!categoryId) {
        throw new Error(`Category not found or inactive: ${group}`);
      }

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

      if (result.rows[0].was_inserted) {
        inserted++;
      } else {
        updated++;
      }
    }

    await client.query("COMMIT");

    return {
      status: "success",
      inserted,
      updated,
      total: inserted + updated,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    app.log.error(error);

    return reply.code(400).send({
      status: "error",
      message: error.message || "Bulk import failed",
    });
  } finally {
    client.release();
  }
});

// ==========================================
// Meal Plan API
// ==========================================

// دریافت برنامه غذایی یک مرکز در ماه مشخص
app.get("/api/menu-plans", async (request, reply) => {
  const { project_id, center_id, year, month } = request.query;

  if (!project_id || !center_id || !year || !month) {
    return reply.code(400).send({
      status: "error",
      message: "project_id, center_id, year and month are required",
    });
  }

  try {
    const planResult = await pool.query(
      `SELECT id, project_id, center_id, plan_year, plan_month,
              plan_title, status, created_at
       FROM meal_plans
       WHERE project_id = $1
         AND center_id = $2
         AND plan_year = $3
         AND plan_month = $4`,
      [project_id, center_id, year, month]
    );

    if (planResult.rows.length === 0) {
      return {
        status: "success",
        plan: null,
        items: [],
      };
    }

    const plan = planResult.rows[0];

    const itemsResult = await pool.query(
      `SELECT mpi.id, mpi.plan_date, mpi.food_id,
              f.food_code, f.food_name,
              mpi.planned_portions, mpi.meal_type, mpi.description
       FROM meal_plan_items mpi
       JOIN foods f ON f.id = mpi.food_id
       WHERE mpi.meal_plan_id = $1
       ORDER BY mpi.plan_date, mpi.id`,
      [plan.id]
    );

    return {
      status: "success",
      plan,
      items: itemsResult.rows,
    };
  } catch (error) {
    request.log.error(error);
    return reply.code(500).send({
      status: "error",
      message: "Failed to retrieve menu plan",
    });
  }
});

// ذخیره برنامه غذایی
app.put("/api/menu-plans", async (request, reply) => {
  const {
    project_id,
    center_id,
    year,
    month,
    title,
    status,
    items,
  } = request.body || {};

  if (
    !project_id ||
    !center_id ||
    !Number.isInteger(Number(year)) ||
    !Number.isInteger(Number(month)) ||
    Number(month) < 1 ||
    Number(month) > 12 ||
    !Array.isArray(items)
  ) {
    return reply.code(400).send({
      status: "error",
      message: "Invalid menu plan data",
    });
  }

  const allowedStatuses = ["draft", "finalized"];

  if (!allowedStatuses.includes(status)) {
    return reply.code(400).send({
      status: "error",
      message: "Invalid plan status",
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // بررسی تعلق مرکز به پروژه
    const centerResult = await client.query(
      `SELECT id
       FROM food_centers
       WHERE id = $1 AND project_id = $2 AND is_active = true`,
      [center_id, project_id]
    );

    if (centerResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return reply.code(400).send({
        status: "error",
        message: "Center does not belong to this project or is inactive",
      });
    }

    // بررسی برنامه قبلی
    const existingResult = await client.query(
      `SELECT id, status
       FROM meal_plans
       WHERE center_id = $1
         AND plan_year = $2
         AND plan_month = $3
       FOR UPDATE`,
      [center_id, year, month]
    );

    let planId;

    if (existingResult.rows.length > 0) {
      const existing = existingResult.rows[0];

      if (existing.status === "finalized") {
        await client.query("ROLLBACK");
        return reply.code(409).send({
          status: "error",
          message: "Finalized plan cannot be changed",
        });
      }

      planId = existing.id;

      await client.query(
        `UPDATE meal_plans
         SET plan_title = $1, status = $2
         WHERE id = $3`,
        [title || null, status, planId]
      );

      await client.query(
        `DELETE FROM meal_plan_items WHERE meal_plan_id = $1`,
        [planId]
      );
    } else {
      const insertResult = await client.query(
        `INSERT INTO meal_plans
         (project_id, center_id, plan_year, plan_month, plan_title, status)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [project_id, center_id, year, month, title || null, status]
      );

      planId = insertResult.rows[0].id;
    }

    // جلوگیری از ثبت داده نامعتبر یا غذای متعلق به پروژه دیگر
    for (const item of items) {
      const portions = Number(item.planned_portions);

      if (
        !item.plan_date ||
        !item.food_id ||
        !Number.isInteger(portions) ||
        portions < 0
      ) {
        throw new Error("Invalid menu plan item");
      }

      const foodResult = await client.query(
        `SELECT id
         FROM foods
         WHERE id = $1
           AND project_id = $2
           AND is_active = true`,
        [item.food_id, project_id]
      );

      if (foodResult.rows.length === 0) {
        throw new Error("Food does not belong to this project or is inactive");
      }

      await client.query(
        `INSERT INTO meal_plan_items
         (meal_plan_id, plan_date, food_id, planned_portions, meal_type, description)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          planId,
          item.plan_date,
          item.food_id,
          portions,
          item.meal_type || null,
          item.description || null,
        ]
      );
    }

    await client.query("COMMIT");

    return {
      status: "success",
      message: "Menu plan saved successfully",
      plan_id: planId,
      item_count: items.length,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    request.log.error(error);

    return reply.code(400).send({
      status: "error",
      message: error.message || "Failed to save menu plan",
    });
  } finally {
    client.release();
  }
});

// Start server
const port = Number(process.env.PORT ?? 3000);

app.listen({ host: "0.0.0.0", port }).catch((error) => {
  app.log.error(error);
  process.exit(1);
});

// Graceful shutdown
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    await pool.end();
    await app.close();
    process.exit(0);
  });
}
