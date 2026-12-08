-- DBL TRACKER – Academic Excellence Intelligence (Anudip Foundation)
-- MySQL 8+ Relational Schema (UTF8MB4)

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- 1. Users (RBAC: ADMIN, AE_MANAGER, AE_MEMBER)
CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(150) NOT NULL,
  email VARCHAR(191) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('ADMIN', 'AE_MANAGER', 'AE_MEMBER') NOT NULL DEFAULT 'AE_MEMBER',
  state VARCHAR(100) NULL,
  centre_code VARCHAR(100) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. File Upload History
CREATE TABLE IF NOT EXISTS file_upload_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  upload_uuid CHAR(36) NOT NULL,
  dataset_type ENUM('DBL_OBSERVATION', 'SESSION_SCHEDULED', 'AE_ALIGNMENT', 'PILOT_BATCHES', 'CONTROL_BATCHES') NOT NULL,
  import_mode ENUM('INCREMENTAL', 'FULL_REFRESH') NOT NULL DEFAULT 'INCREMENTAL',
  original_filename VARCHAR(255) NOT NULL,
  file_size_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  file_hash_sha256 CHAR(64) NOT NULL,
  uploaded_by_user_id BIGINT UNSIGNED NULL,
  uploaded_by_email VARCHAR(191) NULL,
  total_rows INT UNSIGNED NOT NULL DEFAULT 0,
  valid_rows INT UNSIGNED NOT NULL DEFAULT 0,
  imported_rows INT UNSIGNED NOT NULL DEFAULT 0,
  duplicate_rows INT UNSIGNED NOT NULL DEFAULT 0,
  rejected_rows INT UNSIGNED NOT NULL DEFAULT 0,
  status ENUM('PREVIEW', 'PROCESSING', 'COMPLETED', 'FAILED', 'ROLLED_BACK') NOT NULL DEFAULT 'PROCESSING',
  header_validation_json JSON NULL,
  error_summary TEXT NULL,
  rolled_back_at DATETIME NULL,
  rolled_back_by_user_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_upload_uuid (upload_uuid),
  KEY idx_upload_dataset_status (dataset_type, status),
  KEY idx_upload_created (created_at),
  CONSTRAINT fk_upload_user FOREIGN KEY (uploaded_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Preserved Original Source Headers per Upload
CREATE TABLE IF NOT EXISTS upload_source_headers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  upload_id BIGINT UNSIGNED NOT NULL,
  dataset_type ENUM('DBL_OBSERVATION', 'SESSION_SCHEDULED', 'AE_ALIGNMENT', 'PILOT_BATCHES', 'CONTROL_BATCHES') NOT NULL,
  column_index INT UNSIGNED NOT NULL,
  original_header VARCHAR(255) NOT NULL,
  normalized_header VARCHAR(255) NOT NULL,
  is_expected TINYINT(1) NOT NULL DEFAULT 1,
  is_unexpected TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_headers_upload (upload_id),
  CONSTRAINT fk_headers_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Raw Imported Rows (Preserves 100% of original Excel rows as JSON)
CREATE TABLE IF NOT EXISTS raw_imported_rows (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  upload_id BIGINT UNSIGNED NOT NULL,
  dataset_type ENUM('DBL_OBSERVATION', 'SESSION_SCHEDULED', 'AE_ALIGNMENT', 'PILOT_BATCHES', 'CONTROL_BATCHES') NOT NULL,
  excel_row_number INT UNSIGNED NOT NULL,
  row_fingerprint CHAR(64) NOT NULL,
  raw_json JSON NOT NULL,
  ingestion_status ENUM('IMPORTED', 'DUPLICATE', 'REJECTED') NOT NULL DEFAULT 'IMPORTED',
  rejection_reason TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_raw_upload_status (upload_id, ingestion_status),
  KEY idx_raw_dataset_fingerprint (dataset_type, row_fingerprint),
  CONSTRAINT fk_raw_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Import Logs
CREATE TABLE IF NOT EXISTS import_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  upload_id BIGINT UNSIGNED NOT NULL,
  log_level ENUM('INFO', 'WARN', 'ERROR') NOT NULL DEFAULT 'INFO',
  stage VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  details_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_import_logs_upload (upload_id),
  CONSTRAINT fk_import_logs_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. AE Members (Normalized from AE Alignment - PAN India)
CREATE TABLE IF NOT EXISTS ae_members (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NULL,
  email VARCHAR(191) NULL,
  normalized_email VARCHAR(191) NULL,
  employee_code VARCHAR(100) NULL,
  role VARCHAR(150) NULL,
  state VARCHAR(100) NULL,
  centre_code VARCHAR(100) NULL,
  normalized_centre_code VARCHAR(100) NULL,
  reporting_manager VARCHAR(191) NULL,
  manager_employee_code VARCHAR(100) NULL,
  dotted_line_reporting VARCHAR(191) NULL,
  dotted_line_reporting_email VARCHAR(191) NULL,
  ae_email VARCHAR(191) NULL,
  normalized_ae_email VARCHAR(191) NULL,
  latest_grade VARCHAR(100) NULL,
  funder_name VARCHAR(191) NULL,
  date_of_joining DATE NULL,
  original_doj VARCHAR(100) NULL,
  emp_name_id VARCHAR(191) NULL,
  dbl_training_completed VARCHAR(50) NULL,
  focus_trainer VARCHAR(50) NULL,
  source_fingerprint CHAR(64) NOT NULL,
  raw_row_id BIGINT UNSIGNED NULL,
  original_row_json JSON NULL,
  upload_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ae_fingerprint (source_fingerprint),
  KEY idx_ae_norm_email (normalized_ae_email),
  KEY idx_ae_trainer_norm_email (normalized_email),
  KEY idx_ae_state_centre (state, normalized_centre_code),
  KEY idx_ae_upload (upload_id),
  CONSTRAINT fk_ae_raw_row FOREIGN KEY (raw_row_id) REFERENCES raw_imported_rows (id) ON DELETE SET NULL,
  CONSTRAINT fk_ae_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Trainers (Normalized from AE Alignment / Session Scheduled / Observations)
CREATE TABLE IF NOT EXISTS trainers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NULL,
  email VARCHAR(191) NOT NULL,
  normalized_email VARCHAR(191) NOT NULL,
  employee_code VARCHAR(100) NULL,
  role VARCHAR(150) NULL,
  state VARCHAR(100) NULL,
  centre_code VARCHAR(100) NULL,
  normalized_centre_code VARCHAR(100) NULL,
  reporting_manager VARCHAR(191) NULL,
  manager_employee_code VARCHAR(100) NULL,
  dotted_line_reporting VARCHAR(191) NULL,
  dotted_line_reporting_email VARCHAR(191) NULL,
  ae_email VARCHAR(191) NULL,
  normalized_ae_email VARCHAR(191) NULL,
  latest_grade VARCHAR(100) NULL,
  funder_name VARCHAR(191) NULL,
  date_of_joining DATE NULL,
  original_doj VARCHAR(100) NULL,
  dbl_training_completed VARCHAR(50) NULL,
  focus_trainer VARCHAR(50) NULL,
  alignment_source ENUM('AE_ALIGNMENT', 'SESSION_SCHEDULED', 'DBL_OBSERVATION') NOT NULL DEFAULT 'AE_ALIGNMENT',
  source_fingerprint CHAR(64) NOT NULL,
  raw_row_id BIGINT UNSIGNED NULL,
  original_row_json JSON NULL,
  upload_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_trainer_fingerprint (source_fingerprint),
  KEY idx_trainer_norm_email (normalized_email),
  KEY idx_trainer_state_centre (state, normalized_centre_code),
  KEY idx_trainer_ae_email (normalized_ae_email),
  KEY idx_trainer_upload (upload_id),
  CONSTRAINT fk_trainer_raw_row FOREIGN KEY (raw_row_id) REFERENCES raw_imported_rows (id) ON DELETE SET NULL,
  CONSTRAINT fk_trainer_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Scheduled Sessions
CREATE TABLE IF NOT EXISTS scheduled_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  slot_date DATE NULL,
  original_slot_date VARCHAR(100) NULL,
  trainer_email VARCHAR(191) NULL,
  normalized_trainer_email VARCHAR(191) NULL,
  trainer_id BIGINT UNSIGNED NULL,
  batch_code VARCHAR(150) NULL,
  normalized_batch_code VARCHAR(150) NULL,
  centre_code VARCHAR(100) NULL,
  normalized_centre_code VARCHAR(100) NULL,
  program_name VARCHAR(255) NULL,
  g_meet_id VARCHAR(255) NULL,
  batch_status VARCHAR(100) NULL,
  actual_status VARCHAR(100) NULL,
  scheduled_start_time VARCHAR(64) NULL,
  actual_start_time VARCHAR(64) NULL,
  scheduled_end_time VARCHAR(64) NULL,
  actual_end_time VARCHAR(64) NULL,
  class_link TEXT NULL,
  form_status VARCHAR(100) NULL,
  source_fingerprint CHAR(64) NOT NULL,
  raw_row_id BIGINT UNSIGNED NULL,
  original_row_json JSON NULL,
  upload_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_session_fingerprint (source_fingerprint),
  KEY idx_session_match_lookup (normalized_trainer_email, normalized_batch_code, slot_date),
  KEY idx_session_slot_date (slot_date),
  KEY idx_session_centre (normalized_centre_code),
  KEY idx_session_upload (upload_id),
  CONSTRAINT fk_session_trainer FOREIGN KEY (trainer_id) REFERENCES trainers (id) ON DELETE SET NULL,
  CONSTRAINT fk_session_raw_row FOREIGN KEY (raw_row_id) REFERENCES raw_imported_rows (id) ON DELETE SET NULL,
  CONSTRAINT fk_session_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. DBL Observations
CREATE TABLE IF NOT EXISTS dbl_observations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  observation_reference VARCHAR(191) NULL,
  conc_value VARCHAR(255) NULL,
  observer_email VARCHAR(191) NULL,
  normalized_observer_email VARCHAR(191) NULL,
  observer_ae_member_id BIGINT UNSIGNED NULL,
  trainer_email VARCHAR(191) NULL,
  normalized_trainer_email VARCHAR(191) NULL,
  trainer_id BIGINT UNSIGNED NULL,
  observation_date DATE NULL,
  original_observation_date VARCHAR(100) NULL,
  submission_date DATE NULL,
  original_submission_date VARCHAR(100) NULL,
  submission_time VARCHAR(64) NULL,
  module_name VARCHAR(255) NULL,
  topic TEXT NULL,
  batch_code VARCHAR(150) NULL,
  normalized_batch_code VARCHAR(150) NULL,
  centre_code VARCHAR(100) NULL,
  normalized_centre_code VARCHAR(100) NULL,
  students_attending INT NULL,
  observation_type VARCHAR(150) NULL,
  did_interact_with_students VARCHAR(100) NULL,
  students_present_interaction INT NULL,
  students_actively_responded INT NULL,
  remarks TEXT NULL,
  overall_experience TEXT NULL,
  total_target DECIMAL(10,2) NULL,
  total_na DECIMAL(10,2) NULL,
  final_target DECIMAL(10,2) NULL,
  total_achieved DECIMAL(10,2) NULL,
  total_achieved_percentage DECIMAL(7,2) NULL,
  facilitation_skills_percentage DECIMAL(7,2) NULL,
  independent_learning_percentage DECIMAL(7,2) NULL,
  discovery_learning_percentage DECIMAL(7,2) NULL,
  validation_application_percentage DECIMAL(7,2) NULL,
  subject_matter_expertise_percentage DECIMAL(7,2) NULL,
  interaction_percentage DECIMAL(7,2) NULL,
  source_fingerprint CHAR(64) NOT NULL,
  raw_row_id BIGINT UNSIGNED NULL,
  original_row_json JSON NULL,
  upload_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_obs_fingerprint (source_fingerprint),
  KEY idx_obs_observer_email (normalized_observer_email),
  KEY idx_obs_trainer_email (normalized_trainer_email),
  KEY idx_obs_date (observation_date),
  KEY idx_obs_batch (normalized_batch_code),
  KEY idx_obs_centre (normalized_centre_code),
  KEY idx_obs_match_lookup (normalized_trainer_email, normalized_batch_code, observation_date),
  KEY idx_obs_upload (upload_id),
  CONSTRAINT fk_obs_ae_member FOREIGN KEY (observer_ae_member_id) REFERENCES ae_members (id) ON DELETE SET NULL,
  CONSTRAINT fk_obs_trainer FOREIGN KEY (trainer_id) REFERENCES trainers (id) ON DELETE SET NULL,
  CONSTRAINT fk_obs_raw_row FOREIGN KEY (raw_row_id) REFERENCES raw_imported_rows (id) ON DELETE SET NULL,
  CONSTRAINT fk_obs_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Observation-Session Matches
CREATE TABLE IF NOT EXISTS observation_session_matches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  observation_id BIGINT UNSIGNED NOT NULL,
  ae_member_id BIGINT UNSIGNED NULL,
  trainer_id BIGINT UNSIGNED NULL,
  scheduled_session_id BIGINT UNSIGNED NULL,
  matching_status ENUM(
    'Matched – Confirmed',
    'Matched – Partial',
    'Trainer Not Found',
    'AE Member Not Found',
    'Batch Code Mismatch',
    'Date Mismatch',
    'Session Not Found',
    'Multiple Session Matches',
    'Requires Manual Verification'
  ) NOT NULL DEFAULT 'Requires Manual Verification',
  confidence_score DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  match_method ENUM('AUTO', 'MANUAL') NOT NULL DEFAULT 'AUTO',
  match_details_json JSON NULL,
  candidate_session_ids_json JSON NULL,
  matched_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  verified_by_user_id BIGINT UNSIGNED NULL,
  verified_at DATETIME NULL,
  notes TEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_match_observation (observation_id),
  KEY idx_match_status (matching_status),
  KEY idx_match_session (scheduled_session_id),
  KEY idx_match_ae (ae_member_id),
  KEY idx_match_trainer (trainer_id),
  CONSTRAINT fk_match_obs FOREIGN KEY (observation_id) REFERENCES dbl_observations (id) ON DELETE CASCADE,
  CONSTRAINT fk_match_ae FOREIGN KEY (ae_member_id) REFERENCES ae_members (id) ON DELETE SET NULL,
  CONSTRAINT fk_match_trainer FOREIGN KEY (trainer_id) REFERENCES trainers (id) ON DELETE SET NULL,
  CONSTRAINT fk_match_session FOREIGN KEY (scheduled_session_id) REFERENCES scheduled_sessions (id) ON DELETE SET NULL,
  CONSTRAINT fk_match_verifier FOREIGN KEY (verified_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Data Quality Exceptions
CREATE TABLE IF NOT EXISTS data_quality_exceptions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  observation_id BIGINT UNSIGNED NULL,
  scheduled_session_id BIGINT UNSIGNED NULL,
  upload_id BIGINT UNSIGNED NULL,
  raw_row_id BIGINT UNSIGNED NULL,
  dataset_type ENUM('DBL_OBSERVATION', 'SESSION_SCHEDULED', 'AE_ALIGNMENT', 'PILOT_BATCHES', 'CONTROL_BATCHES') NOT NULL,
  original_filename VARCHAR(255) NULL,
  excel_row_number INT UNSIGNED NULL,
  error_category VARCHAR(100) NOT NULL,
  error_explanation TEXT NOT NULL,
  suggested_correction TEXT NULL,
  resolution_status ENUM('OPEN', 'IN_REVIEW', 'RESOLVED', 'IGNORED') NOT NULL DEFAULT 'OPEN',
  resolved_by_user_id BIGINT UNSIGNED NULL,
  resolved_at DATETIME NULL,
  resolution_notes TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_exc_status_cat (resolution_status, error_category),
  KEY idx_exc_obs (observation_id),
  KEY idx_exc_upload (upload_id),
  CONSTRAINT fk_exc_obs FOREIGN KEY (observation_id) REFERENCES dbl_observations (id) ON DELETE CASCADE,
  CONSTRAINT fk_exc_session FOREIGN KEY (scheduled_session_id) REFERENCES scheduled_sessions (id) ON DELETE CASCADE,
  CONSTRAINT fk_exc_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE,
  CONSTRAINT fk_exc_raw FOREIGN KEY (raw_row_id) REFERENCES raw_imported_rows (id) ON DELETE SET NULL,
  CONSTRAINT fk_exc_resolver FOREIGN KEY (resolved_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NULL,
  user_email VARCHAR(191) NULL,
  user_role VARCHAR(50) NULL,
  action VARCHAR(120) NOT NULL,
  entity_type VARCHAR(100) NULL,
  entity_id VARCHAR(100) NULL,
  details_json JSON NULL,
  ip_address VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_action_time (action, created_at),
  KEY idx_audit_user (user_id),
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. Pilot Batches
CREATE TABLE IF NOT EXISTS pilot_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  centre_code VARCHAR(100) NULL,
  normalized_centre_code VARCHAR(100) NULL,
  batch_code VARCHAR(150) NOT NULL,
  normalized_batch_code VARCHAR(150) NOT NULL,
  observing_ae VARCHAR(191) NULL,
  normalized_observing_ae VARCHAR(191) NULL,
  source_fingerprint CHAR(64) NOT NULL,
  raw_row_id BIGINT UNSIGNED NULL,
  original_row_json JSON NULL,
  upload_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pilot_batch_fingerprint (source_fingerprint),
  KEY idx_pilot_batch_code (normalized_batch_code),
  KEY idx_pilot_centre_code (normalized_centre_code),
  KEY idx_pilot_observing_ae (normalized_observing_ae),
  KEY idx_pilot_upload (upload_id),
  CONSTRAINT fk_pilot_raw_row FOREIGN KEY (raw_row_id) REFERENCES raw_imported_rows (id) ON DELETE SET NULL,
  CONSTRAINT fk_pilot_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. Control Batches
CREATE TABLE IF NOT EXISTS control_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  centre_code VARCHAR(100) NULL,
  normalized_centre_code VARCHAR(100) NULL,
  batch_code VARCHAR(150) NOT NULL,
  normalized_batch_code VARCHAR(150) NOT NULL,
  observing_ae VARCHAR(191) NULL,
  normalized_observing_ae VARCHAR(191) NULL,
  source_fingerprint CHAR(64) NOT NULL,
  raw_row_id BIGINT UNSIGNED NULL,
  original_row_json JSON NULL,
  upload_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_control_batch_fingerprint (source_fingerprint),
  KEY idx_control_batch_code (normalized_batch_code),
  KEY idx_control_centre_code (normalized_centre_code),
  KEY idx_control_observing_ae (normalized_observing_ae),
  KEY idx_control_upload (upload_id),
  CONSTRAINT fk_control_raw_row FOREIGN KEY (raw_row_id) REFERENCES raw_imported_rows (id) ON DELETE SET NULL,
  CONSTRAINT fk_control_upload FOREIGN KEY (upload_id) REFERENCES file_upload_history (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 15. Transient Chunk Upload Sessions (Serverless / Multi-instance safe)
CREATE TABLE IF NOT EXISTS upload_chunk_sessions (
  upload_session_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  dataset_type VARCHAR(32) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  file_size_bytes BIGINT UNSIGNED NOT NULL,
  total_chunks INT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (upload_session_id),
  KEY idx_chunk_sess_user (user_id, created_at),
  KEY idx_chunk_sess_exp (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 16. Transient Chunk Binary Parts
CREATE TABLE IF NOT EXISTS upload_chunk_parts (
  upload_session_id CHAR(36) NOT NULL,
  chunk_index INT UNSIGNED NOT NULL,
  chunk_data LONGBLOB NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (upload_session_id, chunk_index),
  CONSTRAINT fk_chunk_part_session FOREIGN KEY (upload_session_id) REFERENCES upload_chunk_sessions (upload_session_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 17. Transient Upload Preview Cache (Gzipped JSON for stateless Vercel confirm)
CREATE TABLE IF NOT EXISTS upload_preview_cache (
  preview_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  dataset_type VARCHAR(32) NOT NULL,
  preview_gzip LONGBLOB NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (preview_id),
  KEY idx_preview_cache_exp (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET FOREIGN_KEY_CHECKS = 1;
