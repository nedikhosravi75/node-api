
import { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import './Warehouse.css';

const API_BASE = 'https://atyieh-food-api-v2.weblines.ir';

type WarehouseSection =
  | 'dashboard'
  | 'inventory'
  | 'forecast'
  | 'purchases'
  | 'receipts'
  | 'issues'
  | 'returns'
  | 'reports';

type Project = {
  id: string;
  project_name: string;
};

type Center = {
  id: string;
  project_id: string;
  center_name: string;
  is_active: boolean;
};

type Ingredient = {
  id: string;
  project_id: string;
  ingredient_code: string;
  ingredient_name: string;
  unit: string;
  description: string | null;
  is_active: boolean;
};

type ImportedRow = {
  code: string;
  name: string;
  unit: string;
  quantity: number | '';
  errors: string[];
};

const sections: {
  id: WarehouseSection;
  title: string;
  icon: string;
}[] = [
  { id: 'dashboard', title: 'داشبورد انبار', icon: '▦' },
  { id: 'forecast', title: 'پیش‌بینی نیاز مواد اولیه', icon: '◷' },
  { id: 'inventory', title: 'موجودی و گردش کالا', icon: '▥' },
  { id: 'purchases', title: 'درخواست‌های خرید', icon: '🛒' },
  { id: 'receipts', title: 'رسید و ورود کالا', icon: '↓' },
  { id: 'issues', title: 'حواله و خروج کالا', icon: '↑' },
  { id: 'returns', title: 'برگشت از مصرف', icon: '↶' },
  { id: 'reports', title: 'گزارش‌ها و تحلیل', icon: '▧' },
];

const excelHeaders = [
  'کد کالا',
  'نام کالا',
  'واحد',
  'مقدار موجودی اولیه',
];

function toEnglishDigits(value: string) {
  return value.replace(/[۰-۹]/g, (digit) =>
    String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))
  );
}

function Warehouse() {
  const [activeSection, setActiveSection] =
    useState<WarehouseSection>('dashboard');

  const [projects, setProjects] = useState<Project[]>([]);
  const [centers, setCenters] = useState<Center[]>([]);
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);

  const [projectId, setProjectId] = useState('');
  const [centerId, setCenterId] = useState('');

  const [projectLoading, setProjectLoading] = useState(true);
  const [centerLoading, setCenterLoading] = useState(false);
  const [ingredientLoading, setIngredientLoading] = useState(false);

  const [projectError, setProjectError] = useState('');
  const [centerError, setCenterError] = useState('');
  const [ingredientError, setIngredientError] = useState('');

  const [searchText, setSearchText] = useState('');
  const [importedRows, setImportedRows] = useState<ImportedRow[]>([]);
  const [importMessage, setImportMessage] = useState('');
  const [isReading, setIsReading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // دریافت پروژه‌های مجاز از API
  useEffect(() => {
    let cancelled = false;

    async function loadProjects() {
      setProjectLoading(true);
      setProjectError('');

      try {
        const response = await fetch(`${API_BASE}/api/projects`);

        if (!response.ok) {
          throw new Error('دریافت فهرست پروژه‌ها با خطا مواجه شد.');
        }

        const data = await response.json();

        if (data.status !== 'success' || !Array.isArray(data.projects)) {
          throw new Error('ساختار پاسخ پروژه‌ها معتبر نیست.');
        }

        const allowedProjectIds = ['1', '2'];

        const loadedProjects: Project[] = data.projects
          .filter((item: { id: number | string }) =>
            allowedProjectIds.includes(String(item.id))
          )
          .map(
            (item: { id: number | string; project_name: string }) => ({
              id: String(item.id),
              project_name: item.project_name,
            })
          );

        if (!cancelled) {
          setProjects(loadedProjects);

          setProjectId((currentId) => {
            if (
              currentId &&
              loadedProjects.some((item) => item.id === currentId)
            ) {
              return currentId;
            }

            return loadedProjects[0]?.id ?? '';
          });
        }
      } catch (error) {
        if (!cancelled) {
          setProjects([]);
          setProjectId('');
          setProjectError(
            error instanceof Error
              ? error.message
              : 'ارتباط با سرویس پروژه‌ها برقرار نشد.'
          );
        }
      } finally {
        if (!cancelled) {
          setProjectLoading(false);
        }
      }
    }

    loadProjects();

    return () => {
      cancelled = true;
    };
  }, []);

  // دریافت مراکز فعال پروژه انتخاب‌شده
  useEffect(() => {
    let cancelled = false;

    async function loadCenters() {
      if (!projectId) {
        setCenters([]);
        setCenterId('');
        return;
      }

      setCenterLoading(true);
      setCenterError('');
      setCenters([]);
      setCenterId('');

      try {
        const response = await fetch(
          `${API_BASE}/api/projects/${encodeURIComponent(projectId)}/centers`
        );

        if (!response.ok) {
          throw new Error('دریافت مراکز پروژه با خطا مواجه شد.');
        }

        const data = await response.json();

        if (data.status !== 'success' || !Array.isArray(data.centers)) {
          throw new Error('ساختار پاسخ مراکز معتبر نیست.');
        }

        const loadedCenters: Center[] = data.centers
          .filter((item: Center) => item.is_active !== false)
          .map((item: Center) => ({
            id: String(item.id),
            project_id: String(item.project_id),
            center_name: item.center_name,
            is_active: item.is_active,
          }));

        if (!cancelled) {
          setCenters(loadedCenters);
          setCenterId(loadedCenters[0]?.id ?? '');
        }
      } catch (error) {
        if (!cancelled) {
          setCenters([]);
          setCenterId('');
          setCenterError(
            error instanceof Error
              ? error.message
              : 'ارتباط با سرویس مراکز برقرار نشد.'
          );
        }
      } finally {
        if (!cancelled) {
          setCenterLoading(false);
        }
      }
    }

    loadCenters();

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // دریافت مواد اولیه فعال پروژه انتخاب‌شده
  useEffect(() => {
    let cancelled = false;

    async function loadIngredients() {
      if (!projectId) {
        setIngredients([]);
        setIngredientError('');
        return;
      }

      setIngredientLoading(true);
      setIngredientError('');
      setIngredients([]);

      try {
        const response = await fetch(
          `${API_BASE}/api/projects/${encodeURIComponent(projectId)}/ingredients`
        );

        if (!response.ok) {
          throw new Error('دریافت مواد اولیه پروژه با خطا مواجه شد.');
        }

        const data = await response.json();

        if (
          data.status !== 'success' ||
          !Array.isArray(data.ingredients)
        ) {
          throw new Error('ساختار پاسخ مواد اولیه معتبر نیست.');
        }

        const loadedIngredients: Ingredient[] = data.ingredients.map(
          (item: Ingredient) => ({
            id: String(item.id),
            project_id: String(item.project_id),
            ingredient_code: item.ingredient_code,
            ingredient_name: item.ingredient_name,
            unit: item.unit,
            description: item.description ?? null,
            is_active: item.is_active,
          })
        );

        if (!cancelled) {
          setIngredients(loadedIngredients);
        }
      } catch (error) {
        if (!cancelled) {
          setIngredients([]);
          setIngredientError(
            error instanceof Error
              ? error.message
              : 'ارتباط با سرویس مواد اولیه برقرار نشد.'
          );
        }
      } finally {
        if (!cancelled) {
          setIngredientLoading(false);
        }
      }
    }

    loadIngredients();

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const activeProject = projects.find(
    (project) => project.id === projectId
  );

  const activeCenter = centers.find(
    (center) => center.id === centerId
  );

  const activeTitle =
    sections.find((section) => section.id === activeSection)?.title ??
    'مدیریت انبار';

  const filteredIngredients = useMemo(() => {
    const query = searchText.trim().toLowerCase();

    if (!query) return ingredients;

    return ingredients.filter(
      (item) =>
        item.ingredient_name.toLowerCase().includes(query) ||
        item.ingredient_code.toLowerCase().includes(query)
    );
  }, [ingredients, searchText]);

  const filteredImportedRows = useMemo(() => {
    const query = searchText.trim().toLowerCase();

    if (!query) return importedRows;

    return importedRows.filter(
      (row) =>
        row.name.toLowerCase().includes(query) ||
        row.code.toLowerCase().includes(query)
    );
  }, [importedRows, searchText]);

  function handleProjectChange(value: string) {
    setProjectId(value);
    setImportedRows([]);
    setSearchText('');
    setImportMessage('');
    setCenterError('');
    setIngredientError('');
  }

  function downloadTemplate() {
    const worksheet = XLSX.utils.aoa_to_sheet([
      excelHeaders,
      ['ING-001', 'نمونه کالا', 'کیلوگرم', 0],
    ]);

    worksheet['!cols'] = [
      { wch: 18 },
      { wch: 35 },
      { wch: 18 },
      { wch: 24 },
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'قالب موجودی');
    XLSX.writeFile(workbook, 'قالب_ورود_اطلاعات_انبار.xlsx');
  }

  // خروجی اکسل: در صورت وجود پیش‌نمایش، همان پیش‌نمایش؛
  // در غیر این صورت، فهرست مواد اولیه پروژه
  function exportPreview() {
    let rows: (string | number)[][];

    if (importedRows.length > 0) {
      rows = importedRows.map((row) => [
        row.code,
        row.name,
        row.unit,
        row.quantity,
      ]);
    } else if (ingredients.length > 0) {
      rows = filteredIngredients.map((item) => [
        item.ingredient_code,
        item.ingredient_name,
        item.unit,
        '',
      ]);
    } else {
      setImportMessage('اطلاعاتی برای خروجی گرفتن وجود ندارد.');
      return;
    }

    const worksheet = XLSX.utils.aoa_to_sheet([
      excelHeaders,
      ...rows,
    ]);

    worksheet['!cols'] = [
      { wch: 18 },
      { wch: 35 },
      { wch: 18 },
      { wch: 24 },
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'اطلاعات انبار');

    XLSX.writeFile(
      workbook,
      importedRows.length > 0
        ? 'پیش_نمایش_اطلاعات_انبار.xlsx'
        : 'فهرست_مواد_اولیه.xlsx'
    );
  }

  async function handleExcelImport(
    event: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = event.target.files?.[0];

    if (!file) return;

    setIsReading(true);
    setImportMessage('');
    setImportedRows([]);

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];

      if (!firstSheetName) {
        throw new Error('فایل اکسل فاقد برگه اطلاعات است.');
      }

      const worksheet = workbook.Sheets[firstSheetName];

      const rawRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
        header: 1,
        defval: '',
        raw: false,
      });

      if (rawRows.length < 2) {
        throw new Error('فایل انتخاب‌شده فاقد اطلاعات است.');
      }

      const headerRow = rawRows[0].map((value) =>
        String(value ?? '').trim()
      );

      const requiredHeaders = [
        'کد کالا',
        'نام کالا',
        'واحد',
        'مقدار موجودی اولیه',
      ];

      const missingHeaders = requiredHeaders.filter(
        (header) => !headerRow.includes(header)
      );

      if (missingHeaders.length > 0) {
        throw new Error(
          `ستون‌های زیر در فایل وجود ندارند: ${missingHeaders.join('، ')}`
        );
      }

      const indexes = requiredHeaders.map((header) =>
        headerRow.indexOf(header)
      );

      const parsedRows: ImportedRow[] = rawRows
        .slice(1)
        .filter((row) => row.some((value) => String(value ?? '').trim()))
        .map((row) => {
          const code = String(row[indexes[0]] ?? '').trim();
          const name = String(row[indexes[1]] ?? '').trim();
          const unit = String(row[indexes[2]] ?? '').trim();

          const rawQuantity = toEnglishDigits(
            String(row[indexes[3]] ?? '').trim()
          );

          const quantity =
            rawQuantity === '' ? '' : Number(rawQuantity);

          const errors: string[] = [];

          if (!code) errors.push('کد کالا وارد نشده است.');
          if (!name) errors.push('نام کالا وارد نشده است.');
          if (!unit) errors.push('واحد کالا وارد نشده است.');

          if (
            quantity === '' ||
            !Number.isFinite(quantity) ||
            quantity < 0
          ) {
            errors.push('مقدار موجودی معتبر نیست.');
          }

          return {
            code,
            name,
            unit,
            quantity:
              typeof quantity === 'number' &&
              Number.isFinite(quantity)
                ? quantity
                : '',
            errors,
          };
        });

      const codeCounts = new Map<string, number>();

      parsedRows.forEach((row) => {
        if (row.code) {
          codeCounts.set(
            row.code,
            (codeCounts.get(row.code) ?? 0) + 1
          );
        }
      });

      parsedRows.forEach((row) => {
        if (row.code && (codeCounts.get(row.code) ?? 0) > 1) {
          row.errors.push('کد کالا در فایل تکراری است.');
        }
      });

      if (parsedRows.length === 0) {
        throw new Error('هیچ ردیف اطلاعاتی قابل خواندن نیست.');
      }

      setImportedRows(parsedRows);

      const errorCount = parsedRows.filter(
        (row) => row.errors.length > 0
      ).length;

      setImportMessage(
        `تعداد ${parsedRows.length} ردیف خوانده شد؛ ${errorCount} ردیف دارای خطا است.`
      );
    } catch (error) {
      setImportedRows([]);
      setImportMessage(
        error instanceof Error
          ? error.message
          : 'خواندن فایل اکسل با خطا مواجه شد.'
      );
    } finally {
      setIsReading(false);

      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  const validCount = importedRows.filter(
    (row) => row.errors.length === 0
  ).length;

  const errorCount = importedRows.length - validCount;

  return (
    <div className="warehouse-page" dir="rtl">
      <section className="warehouse-heading">
        <div className="warehouse-heading-title">
          <div className="warehouse-heading-icon">▥</div>
          <div>
            <h1>مدیریت انبار</h1>
            <p>
              مدیریت موجودی، تأمین و گردش مواد اولیه مراکز طبخ
            </p>
          </div>
        </div>

        <span className="warehouse-version">ماژول انبار</span>
      </section>

      <section className="warehouse-context">
        <div className="warehouse-context-title">
          <strong>محدوده عملیاتی انبار</strong>
          <small>پروژه و مرکز طبخ موردنظر را انتخاب کنید.</small>
        </div>

        <div className="warehouse-selects">
          <label>
            <span>پروژه</span>
            <select
              value={projectId}
              disabled={projectLoading || projects.length === 0}
              onChange={(event) =>
                handleProjectChange(event.target.value)
              }
            >
              {projectLoading && (
                <option value="">در حال دریافت پروژه‌ها...</option>
              )}

              {!projectLoading && projects.length === 0 && (
                <option value="">پروژه‌ای یافت نشد</option>
              )}

              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.project_name}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>مرکز طبخ</span>
            <select
              value={centerId}
              disabled={centerLoading || centers.length === 0}
              onChange={(event) => {
                setCenterId(event.target.value);
                setImportedRows([]);
                setImportMessage('');
              }}
            >
              {centerLoading && (
                <option value="">در حال دریافت مراکز...</option>
              )}

              {!centerLoading && centers.length === 0 && (
                <option value="">مرکزی برای این پروژه یافت نشد</option>
              )}

              {centers.map((center) => (
                <option key={center.id} value={center.id}>
                  {center.center_name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {projectError && (
          <div className="warehouse-import-message">
            خطا در دریافت پروژه‌ها: {projectError}
          </div>
        )}

        {centerError && (
          <div className="warehouse-import-message">
            خطا در دریافت مراکز: {centerError}
          </div>
        )}
      </section>

      <section className="warehouse-layout">
        <aside className="warehouse-navigation">
          <div className="warehouse-navigation-title">
            بخش‌های انبار
          </div>

          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className={
                activeSection === section.id
                  ? 'warehouse-nav-item active'
                  : 'warehouse-nav-item'
              }
              onClick={() => setActiveSection(section.id)}
            >
              <span className="warehouse-nav-icon">
                {section.icon}
              </span>
              <span>{section.title}</span>
              <span className="warehouse-nav-arrow">‹</span>
            </button>
          ))}
        </aside>

        <main className="warehouse-main">
          <div className="warehouse-main-heading">
            <div>
              <h2>{activeTitle}</h2>
              <p>
                {activeProject?.project_name ?? '—'} ·{' '}
                {activeCenter?.center_name ?? '—'}
              </p>
            </div>

            <span className="warehouse-status">
              آماده طراحی و اتصال
            </span>
          </div>

          {activeSection === 'dashboard' && (
            <>
              <div className="warehouse-stats">
                {[
                  {
                    title: 'اقلام موجودی',
                    value: '—',
                    note: 'تعداد کالاهای دارای موجودی',
                    icon: '▥',
                    color: 'red',
                  },
                  {
                    title: 'اقلام دارای کسری',
                    value: '—',
                    note: 'نیازمند تأمین',
                    icon: '!',
                    color: 'orange',
                  },
                  {
                    title: 'درخواست خرید باز',
                    value: '—',
                    note: 'در انتظار اقدام',
                    icon: '↗',
                    color: 'blue',
                  },
                  {
                    title: 'هشدارهای انبار',
                    value: '—',
                    note: 'انقضا و کنترل موجودی',
                    icon: '◷',
                    color: 'green',
                  },
                ].map((item) => (
                  <div className="warehouse-stat-card" key={item.title}>
                    <div className="warehouse-stat-top">
                      <span>{item.title}</span>
                      <span className={`warehouse-stat-icon ${item.color}`}>
                        {item.icon}
                      </span>
                    </div>
                    <strong>{item.value}</strong>
                    <small>{item.note}</small>
                  </div>
                ))}
              </div>

              <div className="warehouse-panel">
                <div className="warehouse-panel-heading">
                  <div>
                    <h3>وضعیت انبار مرکز انتخاب‌شده</h3>
                    <p>
                      پس از طراحی و اتصال اسناد انبار، اطلاعات واقعی
                      موجودی این مرکز نمایش داده می‌شود.
                    </p>
                  </div>
                </div>

                <div className="warehouse-empty">
                  <span className="warehouse-empty-icon">▥</span>
                  <strong>اطلاعات موجودی هنوز ثبت نشده است</strong>
                  <p>
                    فهرست مواد اولیه پروژه دریافت شده است؛ مانده موجودی
                    پس از راه‌اندازی اسناد انبار نمایش داده می‌شود.
                  </p>
                </div>
              </div>
            </>
          )}

          {activeSection === 'inventory' && (
            <div className="warehouse-panel">
              <div className="warehouse-panel-heading">
                <div>
                  <h3>فهرست مواد اولیه و موجودی</h3>
                  <p>
                    مشخصات مواد اولیه پروژه و اطلاعات موجودی انبار
                  </p>
                </div>
                <button
                  className="warehouse-outline-button"
                  onClick={exportPreview}
                >
                  ↓ خروجی اکسل
                </button>
              </div>

              <div className="warehouse-toolbar">
                <input
                  type="search"
                  placeholder="جست‌وجو بر اساس کد یا نام کالا..."
                  value={searchText}
                  onChange={(event) =>
                    setSearchText(event.target.value)
                  }
                />

                <button
                  className="warehouse-primary-button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  ↑ ورود اطلاعات از اکسل
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls"
                  hidden
                  onChange={handleExcelImport}
                />
              </div>

              <div className="warehouse-excel-tools">
                <button
                  className="warehouse-text-button"
                  onClick={downloadTemplate}
                >
                  دانلود قالب استاندارد اکسل
                </button>
                <span>
                  ورود فایل در این مرحله فقط برای پیش‌نمایش و کنترل
                  اطلاعات است و موجودی را تغییر نمی‌دهد.
                </span>
              </div>

              {ingredientError && (
                <div className="warehouse-import-message">
                  خطا در دریافت مواد اولیه: {ingredientError}
                </div>
              )}

              {importMessage && (
                <div className="warehouse-import-message">
                  {isReading ? 'در حال خواندن فایل...' : importMessage}
                </div>
              )}

              {importedRows.length > 0 && (
                <div className="warehouse-import-summary">
                  <span>کل ردیف‌ها: {importedRows.length}</span>
                  <span className="valid">
                    صحیح: {validCount}
                  </span>
                  <span className="invalid">
                    دارای خطا: {errorCount}
                  </span>
                </div>
              )}

              {!importedRows.length && !ingredientLoading && !ingredientError && (
                <div className="warehouse-import-summary">
                  <span>تعداد مواد اولیه فعال: {ingredients.length}</span>
                  <span>نمایش: {filteredIngredients.length}</span>
                </div>
              )}

              <div className="warehouse-table-wrapper">
                <table className="warehouse-table">
                  <thead>
                    <tr>
                      <th>ردیف</th>
                      <th>کد کالا</th>
                      <th>نام کالا</th>
                      <th>واحد</th>
                      <th>مقدار موجودی اولیه</th>
                      <th>وضعیت کنترل</th>
                    </tr>
                  </thead>

                  <tbody>
                    {ingredientLoading && importedRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="warehouse-table-empty">
                          در حال دریافت مواد اولیه پروژه...
                        </td>
                      </tr>
                    ) : importedRows.length > 0 ? (
                      filteredImportedRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="warehouse-table-empty">
                            موردی مطابق جست‌وجوی شما پیدا نشد.
                          </td>
                        </tr>
                      ) : (
                        filteredImportedRows.map((row, index) => (
                          <tr key={`${row.code}-${index}`}>
                            <td>{index + 1}</td>
                            <td>
                              <strong>{row.code || '—'}</strong>
                            </td>
                            <td>{row.name || '—'}</td>
                            <td>{row.unit || '—'}</td>
                            <td>
                              {row.quantity === '' ? '—' : row.quantity}
                            </td>
                            <td>
                              {row.errors.length === 0 ? (
                                <span className="warehouse-row-valid">
                                  صحیح
                                </span>
                              ) : (
                                <span
                                  className="warehouse-row-invalid"
                                  title={row.errors.join(' | ')}
                                >
                                  {row.errors.length} خطا
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )
                    ) : ingredientError ? (
                      <tr>
                        <td colSpan={6} className="warehouse-table-empty">
                          دریافت اطلاعات مواد اولیه ناموفق بود.
                        </td>
                      </tr>
                    ) : filteredIngredients.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="warehouse-table-empty">
                          {ingredients.length > 0
                            ? 'موردی مطابق جست‌وجوی شما پیدا نشد.'
                            : 'برای این پروژه ماده اولیه فعالی ثبت نشده است.'}
                        </td>
                      </tr>
                    ) : (
                      filteredIngredients.map((item, index) => (
                        <tr key={item.id}>
                          <td>{index + 1}</td>
                          <td>
                            <strong>{item.ingredient_code}</strong>
                          </td>
                          <td>{item.ingredient_name}</td>
                          <td>{item.unit}</td>
                          <td>—</td>
                          <td>
                            <span className="warehouse-row-valid">
                              فعال
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {errorCount > 0 && importedRows.length > 0 && (
                <div className="warehouse-warning">
                  ردیف‌های دارای خطا نباید وارد فرآیند ثبت شوند.
                  جزئیات خطا با قرار دادن نشانگر روی وضعیت هر ردیف
                  قابل مشاهده است.
                </div>
              )}

              {!importedRows.length && ingredients.length > 0 && (
                <div className="warehouse-warning">
                  اطلاعات این جدول، فهرست پایه مواد اولیه پروژه است؛
                  مقدار موجودی واقعی هنوز از اسناد انبار محاسبه نشده است.
                </div>
              )}
            </div>
          )}

          {activeSection !== 'dashboard' &&
            activeSection !== 'inventory' && (
              <div className="warehouse-panel">
                <div className="warehouse-empty">
                  <span className="warehouse-empty-icon">◷</span>
                  <strong>{activeTitle}</strong>
                  <p>
                    ساختار این بخش در حال آماده‌سازی است و در مراحل
                    بعدی به اطلاعات واقعی متصل می‌شود.
                  </p>
                </div>
              </div>
            )}
        </main>
      </section>
    </div>
  );
}

export default Warehouse;
