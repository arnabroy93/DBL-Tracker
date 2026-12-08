# DBL TRACKER – Academic Excellence Intelligence
**Anudip Foundation**

A full-stack, MySQL 8+ data-driven Academic Excellence monitoring and intelligence platform for tracking DBL classroom observations conducted by AE Members against scheduled classes and PAN-India AE alignment records.

---

## Architecture & Technology Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Recharts, Lucide Icons
- **Backend**: Node.js 22, Express.js, TypeScript, REST APIs
- **Database**: MySQL 8+ (`mysql2/promise`, InnoDB, `utf8mb4_unicode_ci`, prepared statements, ACID transactions)
- **Excel Processing**: SheetJS (`xlsx`) for `.xlsx`, `.xls`, `.csv` ingestion & ExcelJS (`exceljs`) for styled report generation

---

## 1. Prerequisites

- Node.js 20+ (tested on Node 22)
- MySQL 8.0+ server (local, Docker, Cloud SQL MySQL, AWS RDS, PlanetScale/Managed MySQL, etc.)

---

## 2. Installation

```bash
npm install
```

---

## 3. Environment Configuration

Copy `.env.example` to `.env` and fill in your MySQL 8+ credentials (never commit `.env` or expose database credentials to frontend code):

```env
MYSQL_HOST=localhost
MYSQL_PORT=3306
MYSQL_USER=dbl_admin
MYSQL_PASSWORD=your_strong_password
MYSQL_DATABASE=dbl_tracker
MYSQL_SSL=false

# Set a strong random hex secret in production
SESSION_SECRET=replace_with_64_char_random_hex

# Optional: require a bootstrap passcode when claiming the first Admin user
ADMIN_BOOTSTRAP_PASSCODE=
```

---

## 4. MySQL 8+ Database Setup & Migration

1. Ensure your MySQL 8+ user has privileges on `dbl_tracker` (or `CREATE DATABASE` permission):
   ```sql
   CREATE DATABASE IF NOT EXISTS dbl_tracker CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```
2. Run the database migration script to create all 12 normalized and raw-storage tables (`users`, `file_upload_history`, `upload_source_headers`, `raw_imported_rows`, `import_logs`, `ae_members`, `trainers`, `scheduled_sessions`, `dbl_observations`, `observation_session_matches`, `data_quality_exceptions`, `audit_logs`):
   ```bash
   npm run db:migrate
   ```
   *(The backend server also runs idempotent `CREATE TABLE IF NOT EXISTS` verification automatically at startup.)*

---

## 5. Development Startup (Backend + Frontend)

Start the unified Express + Vite development server on port `3000`:

```bash
npm run dev
```

- Frontend & API are served at `http://localhost:3000`
- Health endpoint: `GET /api/health`

---

## 6. Administrator Setup Instructions

1. Open the application in your browser (`http://localhost:3000`).
2. When MySQL is connected and no `ADMIN` account exists yet, the login page displays the **First-Run Administrator Setup** form.
3. Enter your Administrator Name, Email (`@anudip.org`), and Password (minimum 8 characters) to create the initial `ADMIN` account in MySQL. Once claimed, the bootstrap endpoint automatically locks itself.
4. From **User Management**, the Administrator can create additional `ADMIN`, `AE_MANAGER`, and `AE_MEMBER` accounts.

---

## 7. Excel Upload & Matching Workflow

1. Navigate to **Upload & Data Management**.
2. Upload the three Excel datasets (recommended order: **AE Alignment – PAN India**, **Session Scheduled**, **DBL Observation Rubric**):
   - Original Excel column headers are preserved verbatim in `upload_source_headers`.
   - Every uploaded row (valid, duplicate, or rejected) is preserved as JSON in `raw_imported_rows`.
   - Missing scores remain `NULL` (never coerced to `0`).
   - Indian (`DD/MM/YYYY`, `DD-MMM-YYYY`), ISO, and Excel serial dates are normalized cleanly.
3. Review the **Import Preview** (header validation, valid/duplicate/invalid counts), choose **Incremental Import** or **Full Dataset Refresh**, and confirm.
4. The deterministic matching engine automatically links AE Members, Trainers, and Scheduled Sessions, assigns one of the 9 matching statuses, and populates **Exception Management**.

---

## 8. Deploying to Vercel

This project is pre-configured for **Vercel** (`vercel.json` + `api/index.ts` serverless Express handler + Vite static frontend in `dist/`):

1. Ensure you have a publicly reachable **MySQL 8+** database (such as Aiven, DigitalOcean Managed MySQL, Railway, AWS RDS, or Azure Database for MySQL) because Vercel Serverless Functions are stateless and cannot connect to `localhost`.
2. Push this repository to GitHub/GitLab/Bitbucket and import it in the **Vercel Dashboard** (or deploy via `vercel` CLI).
   - **Framework Preset**: Vite (auto-detected from `vercel.json`)
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
3. Add the following **Environment Variables** in Vercel Project Settings:
   - Either `MYSQL_URL` (`mysql://user:password@host:port/dbl_tracker?ssl-mode=REQUIRED`) **or** individual `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`, and `MYSQL_SSL=true` (if required by your MySQL host)
   - `SESSION_SECRET` (a strong 64-character random hex string)
   - `ADMIN_BOOTSTRAP_PASSCODE` *(optional)*
4. Deploy! On first request, the serverless backend automatically verifies and creates all required MySQL tables (`users`, `dbl_observations`, `pilot_batches`, `control_batches`, `upload_chunk_sessions`, `upload_preview_cache`, etc.).

---

## 9. Traditional Node.js Production Deployment

1. Build the frontend bundle:
   ```bash
   npm run build
   ```
2. Set `NODE_ENV=production`, configure all `MYSQL_*` and `SESSION_SECRET` environment variables on your hosting platform (Cloud Run, Render, Railway, VPS, etc.), run `npm run db:migrate`, and start the server:
   ```bash
   npm start
   ```
