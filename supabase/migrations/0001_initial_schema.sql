-- ============================================================================
-- Quản lý vận hành TPCN - Initial PostgreSQL Schema, RBAC Helpers & RLS
-- Target: Supabase (PostgreSQL 15+)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Shared Trigger Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = timezone('utc', now());
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Core System, Identity & RBAC Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workspace_meta (
  id text PRIMARY KEY DEFAULT 'main',
  member_uids uuid[] NOT NULL DEFAULT '{}',
  admin_uids uuid[] NOT NULL DEFAULT '{}',
  root_admin_email text NOT NULL DEFAULT 'hoangminhnguyen251020@gmail.com',
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.user_accounts (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  uid text NOT NULL UNIQUE,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL DEFAULT 'Nhân sự',
  department text NOT NULL DEFAULT '',
  position text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'pending'
    CHECK (role IN ('admin', 'manager', 'staff', 'pending')),
  is_active boolean NOT NULL DEFAULT false,
  permissions jsonb NOT NULL DEFAULT '{
    "schedule": "none",
    "plans": "none",
    "barcode": "none",
    "rbac": "none",
    "attendance": "none",
    "returns": "none",
    "promotions": "none",
    "expiry": "none",
    "training": "none",
    "feedback": "none",
    "staff": "none",
    "warehouse": "none"
  }'::jsonb,
  admin_uids uuid[] NOT NULL DEFAULT '{}',
  phone_number text NOT NULL DEFAULT '',
  avatar_url text NOT NULL DEFAULT '',
  sync_email text NOT NULL DEFAULT '',
  employee_code text NOT NULL DEFAULT '',
  birth_date text NOT NULL DEFAULT '',
  gender text NOT NULL DEFAULT ''
    CHECK (gender IN ('male', 'female', 'other', '')),
  address text NOT NULL DEFAULT '',
  id_number text NOT NULL DEFAULT '',
  join_date text NOT NULL DEFAULT '',
  employment_type text NOT NULL DEFAULT ''
    CHECK (employment_type IN ('fulltime', 'parttime', 'probation', 'seasonal', '')),
  work_status text NOT NULL DEFAULT ''
    CHECK (work_status IN ('working', 'on_leave', 'resigned', '')),
  emergency_contact_name text NOT NULL DEFAULT '',
  emergency_contact_phone text NOT NULL DEFAULT '',
  hr_notes text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.admins (
  uid uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.email_invites (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL DEFAULT '',
  department text NOT NULL DEFAULT '',
  position text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'staff'
    CHECK (role IN ('admin', 'manager', 'staff')),
  is_active boolean NOT NULL DEFAULT true,
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  admin_uids uuid[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.staff_directory (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  uid text NOT NULL UNIQUE,
  display_name text NOT NULL DEFAULT '',
  department text NOT NULL DEFAULT '',
  position text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'staff'
    CHECK (role IN ('admin', 'manager', 'staff')),
  is_active boolean NOT NULL DEFAULT true,
  member_uids uuid[] NOT NULL DEFAULT '{}',
  avatar_url text NOT NULL DEFAULT '',
  employee_code text NOT NULL DEFAULT '',
  employment_type text NOT NULL DEFAULT ''
    CHECK (employment_type IN ('fulltime', 'parttime', 'probation', 'seasonal', '')),
  join_date text NOT NULL DEFAULT '',
  work_status text NOT NULL DEFAULT ''
    CHECK (work_status IN ('working', 'on_leave', 'resigned', '')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

-- ----------------------------------------------------------------------------
-- 3. Operations, Scheduling, Attendance & Plans Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shift_registrations (
  id text PRIMARY KEY,
  staff_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  staff_name text NOT NULL,
  department text NOT NULL DEFAULT '',
  date text NOT NULL CHECK (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  shift_type text NOT NULL CHECK (
    shift_type IN (
      'ca_sang', 'hanh_chinh', 'ca_chieu', 'do', 'al', 'ph', 'nb',
      'parttime_1700', 'parttime_1730', 'parttime_1800', 'ca_toi'
    )
  ),
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.work_schedules (
  id text PRIMARY KEY,
  staff_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  staff_name text NOT NULL,
  department text NOT NULL DEFAULT '',
  date text NOT NULL CHECK (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  shift_type text NOT NULL CHECK (
    shift_type IN (
      'ca_sang', 'hanh_chinh', 'ca_chieu', 'do', 'al', 'ph', 'nb',
      'parttime_1700', 'parttime_1730', 'parttime_1800', 'ca_toi'
    )
  ),
  start_time text NOT NULL CHECK (start_time ~ '^[0-9]{2}:[0-9]{2}$'),
  end_time text NOT NULL CHECK (end_time ~ '^[0-9]{2}:[0-9]{2}$'),
  is_published boolean NOT NULL DEFAULT false,
  source_reg_id text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  is_truc_dam boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.schedule_configs (
  id text PRIMARY KEY DEFAULT 'weekly_matrix',
  sort_mode text NOT NULL DEFAULT 'custom'
    CHECK (sort_mode IN ('custom', 'name_asc', 'name_desc', 'position_asc', 'shifts_desc')),
  custom_order text[] NOT NULL DEFAULT '{}',
  hidden_uids text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.attendance_logs (
  id text PRIMARY KEY,
  schedule_id text NOT NULL,
  staff_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  staff_name text NOT NULL,
  department text NOT NULL DEFAULT '',
  date text NOT NULL CHECK (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  shift_type text NOT NULL CHECK (
    shift_type IN (
      'ca_sang', 'hanh_chinh', 'ca_chieu', 'do', 'al', 'ph', 'nb',
      'parttime_1700', 'parttime_1730', 'parttime_1800', 'ca_toi', 'ca_thuc_te'
    )
  ),
  scheduled_start text NOT NULL DEFAULT '00:00',
  scheduled_end text NOT NULL DEFAULT '00:00',
  check_in_time text NOT NULL DEFAULT '',
  check_out_time text NOT NULL DEFAULT '',
  worked_minutes integer NOT NULL DEFAULT 0 CHECK (worked_minutes >= 0),
  status text NOT NULL DEFAULT 'checked_in'
    CHECK (status IN ('checked_in', 'on_time', 'late', 'early_leave', 'completed', 'absent')),
  note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.operational_plans (
  id text PRIMARY KEY,
  title text NOT NULL,
  category text NOT NULL DEFAULT '',
  department text NOT NULL DEFAULT '',
  assignee_uid text NOT NULL DEFAULT '',
  assignee_name text NOT NULL DEFAULT '',
  start_date text NOT NULL DEFAULT '',
  due_date text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'medium'
    CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_progress', 'completed', 'overdue', 'cancelled')),
  kpi_target text NOT NULL DEFAULT '',
  kpi_actual text NOT NULL DEFAULT '',
  milestones text[] NOT NULL DEFAULT '{}',
  notes text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

-- ----------------------------------------------------------------------------
-- 4. Inventory, Warehouse, Promotions, Expiry & Returns Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.barcode_batches (
  id text PRIMARY KEY,
  batch_code text NOT NULL DEFAULT '',
  product_code text NOT NULL DEFAULT '',
  barcode text NOT NULL,
  barcode_format text NOT NULL DEFAULT 'CODE128'
    CHECK (barcode_format IN ('CODE128', 'EAN13')),
  product_name text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  mfg_date text NOT NULL DEFAULT '',
  exp_date text NOT NULL DEFAULT '',
  supplier_name text NOT NULL DEFAULT '',
  scan_count integer NOT NULL DEFAULT 0 CHECK (scan_count >= 0),
  notes text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.return_cases (
  id text PRIMARY KEY,
  staff_uid text NOT NULL DEFAULT '',
  staff_name text NOT NULL,
  supplier_name text NOT NULL,
  product_content text NOT NULL,
  return_policy_detail text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'supplier_processing', 'collected', 'completed', 'rejected')),
  report_date text NOT NULL CHECK (report_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  processing_time text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.return_update_notices (
  id text PRIMARY KEY DEFAULT 'latest',
  updated_by_uid uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by_name text NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.promotions (
  id text PRIMARY KEY,
  stt integer NOT NULL DEFAULT 0,
  assignee_uid text NOT NULL DEFAULT '',
  assignee_name text NOT NULL DEFAULT '',
  campaign_name text NOT NULL,
  start_date text NOT NULL DEFAULT '',
  end_date text NOT NULL DEFAULT '',
  product_code text NOT NULL,
  barcode text NOT NULL DEFAULT '',
  product_name text NOT NULL,
  unit text NOT NULL DEFAULT '',
  expiry_date text NOT NULL DEFAULT '',
  proposed_qty numeric NOT NULL DEFAULT 0 CHECK (proposed_qty >= 0),
  actual_qty numeric NOT NULL DEFAULT 0 CHECK (actual_qty >= 0),
  discount_percent numeric NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
  selling_price numeric NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
  promo_price numeric NOT NULL DEFAULT 0 CHECK (promo_price >= 0),
  notes text NOT NULL DEFAULT '',
  is_parallel_promo boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'paused')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.expiry_items (
  id text PRIMARY KEY,
  stt integer NOT NULL DEFAULT 0,
  system_supplier_name text NOT NULL DEFAULT '',
  product_code text NOT NULL,
  barcode text NOT NULL DEFAULT '',
  product_name text NOT NULL,
  category text NOT NULL,
  batch_code text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  mfg_date text NOT NULL DEFAULT '',
  expiry_date text NOT NULL CHECK (expiry_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  supplier_name text NOT NULL DEFAULT '',
  return_policy text NOT NULL DEFAULT '',
  return_status text NOT NULL DEFAULT 'none'
    CHECK (return_status IN ('none', 'pending_return', 'returning', 'returned', 'disposed')),
  notes text NOT NULL DEFAULT '',
  assignee_name text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.catalog_products (
  id text PRIMARY KEY,
  stt integer NOT NULL DEFAULT 0,
  product_code text NOT NULL,
  barcode text NOT NULL DEFAULT '',
  product_name text NOT NULL,
  unit text NOT NULL DEFAULT '',
  selling_price numeric NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
  supplier_name text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.supplier_policies (
  id text PRIMARY KEY,
  stt integer NOT NULL DEFAULT 0,
  category text NOT NULL DEFAULT '',
  supplier_name text NOT NULL DEFAULT '',
  system_supplier_name text NOT NULL,
  product_name text NOT NULL DEFAULT '',
  return_policy text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

-- ----------------------------------------------------------------------------
-- 5. Training SOP & Customer Feedback Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.training_sops (
  id text PRIMARY KEY,
  title text NOT NULL,
  category text NOT NULL,
  target_role text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  steps text[] NOT NULL DEFAULT '{}',
  key_notes text NOT NULL DEFAULT '',
  reference_url text NOT NULL DEFAULT '',
  acknowledged_uids uuid[] NOT NULL DEFAULT '{}',
  is_published boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.customer_feedback_trackers (
  id text PRIMARY KEY,
  staff_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  staff_name text NOT NULL,
  department text NOT NULL DEFAULT '',
  position text NOT NULL DEFAULT '',
  submitted_date text NOT NULL CHECK (submitted_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  submitted_count integer NOT NULL DEFAULT 1 CHECK (submitted_count >= 1),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.customer_feedbacks (
  id text PRIMARY KEY,
  tracker_id text NOT NULL REFERENCES public.customer_feedback_trackers(id) ON DELETE CASCADE,
  staff_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  staff_name text NOT NULL,
  department text NOT NULL DEFAULT '',
  position text NOT NULL DEFAULT '',
  submitted_date text NOT NULL CHECK (submitted_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  slot_index integer NOT NULL DEFAULT 1 CHECK (slot_index >= 1),
  category text NOT NULL CHECK (category IN ('product', 'service')),
  product_name text NOT NULL DEFAULT '',
  content text NOT NULL,
  image_data_url text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed')),
  manager_note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

-- ----------------------------------------------------------------------------
-- 6. Performance Indexes
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_user_accounts_email ON public.user_accounts (email);
CREATE INDEX IF NOT EXISTS idx_email_invites_email ON public.email_invites (email);
CREATE INDEX IF NOT EXISTS idx_shift_registrations_date_staff ON public.shift_registrations (date, staff_uid);
CREATE INDEX IF NOT EXISTS idx_work_schedules_date_staff ON public.work_schedules (date, staff_uid);
CREATE INDEX IF NOT EXISTS idx_attendance_logs_date_staff ON public.attendance_logs (date, staff_uid);
CREATE INDEX IF NOT EXISTS idx_operational_plans_status_due ON public.operational_plans (status, due_date);
CREATE INDEX IF NOT EXISTS idx_barcode_batches_code ON public.barcode_batches (product_code, barcode);
CREATE INDEX IF NOT EXISTS idx_return_cases_status_date ON public.return_cases (status, report_date);
CREATE INDEX IF NOT EXISTS idx_promotions_status_expiry ON public.promotions (status, expiry_date);
CREATE INDEX IF NOT EXISTS idx_promotions_product_code ON public.promotions (product_code);
CREATE INDEX IF NOT EXISTS idx_expiry_items_expiry_date ON public.expiry_items (expiry_date);
CREATE INDEX IF NOT EXISTS idx_expiry_items_product_code ON public.expiry_items (product_code);
CREATE INDEX IF NOT EXISTS idx_catalog_products_code ON public.catalog_products (product_code);
CREATE INDEX IF NOT EXISTS idx_supplier_policies_sys_name ON public.supplier_policies (system_supplier_name);
CREATE INDEX IF NOT EXISTS idx_feedback_trackers_date_staff ON public.customer_feedback_trackers (submitted_date, staff_uid);
CREATE INDEX IF NOT EXISTS idx_feedbacks_tracker ON public.customer_feedbacks (tracker_id);

-- ----------------------------------------------------------------------------
-- 7. Attach updated_at Triggers
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'workspace_meta',
    'user_accounts',
    'admins',
    'email_invites',
    'staff_directory',
    'shift_registrations',
    'work_schedules',
    'schedule_configs',
    'attendance_logs',
    'operational_plans',
    'barcode_batches',
    'return_cases',
    'return_update_notices',
    'promotions',
    'expiry_items',
    'catalog_products',
    'supplier_policies',
    'training_sops',
    'customer_feedback_trackers',
    'customer_feedbacks'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();',
      tbl,
      tbl
    );
  END LOOP;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. RBAC Security Helper Functions (SECURITY DEFINER, Safe search_path)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.perm_rank(p_level text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_level
    WHEN 'manage' THEN 3
    WHEN 'edit' THEN 2
    WHEN 'view' THEN 1
    ELSE 0
  END;
$$;

CREATE OR REPLACE FUNCTION public.current_user_email()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT lower(trim(coalesce((SELECT email FROM auth.users WHERE id = auth.uid()), '')));
$$;

CREATE OR REPLACE FUNCTION public.is_root_admin()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed boolean := false;
  v_root_email text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  SELECT
    lower(trim(coalesce(email, ''))),
    (email_confirmed_at IS NOT NULL)
  INTO v_email, v_confirmed
  FROM auth.users
  WHERE id = v_uid;

  IF NOT coalesce(v_confirmed, false) OR v_email = '' THEN
    RETURN false;
  END IF;

  SELECT lower(trim(coalesce(root_admin_email, '')))
  INTO v_root_email
  FROM public.workspace_meta
  WHERE id = 'main';

  IF v_root_email IS NULL OR v_root_email = '' THEN
    v_root_email := 'hoangminhnguyen251020@gmail.com';
  END IF;

  RETURN v_email = v_root_email;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_workspace_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_root_admin()
    OR EXISTS (SELECT 1 FROM public.admins a WHERE a.uid = auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.user_accounts u
      WHERE u.id = auth.uid() AND u.is_active = true AND u.role = 'admin'
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_member()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_workspace_admin()
    OR EXISTS (
      SELECT 1 FROM public.user_accounts u
      WHERE u.id = auth.uid()
        AND u.is_active = true
        AND u.role IN ('admin', 'manager', 'staff')
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.has_module_perm(p_module text, p_min_level text DEFAULT 'view')
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_active boolean;
  v_perms jsonb;
  v_level text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF public.is_workspace_admin() THEN
    RETURN true;
  END IF;

  SELECT role, is_active, permissions
  INTO v_role, v_active, v_perms
  FROM public.user_accounts
  WHERE id = v_uid;

  IF NOT coalesce(v_active, false) OR v_role IS NULL OR v_role = 'pending' THEN
    RETURN false;
  END IF;

  v_level := v_perms ->> p_module;
  IF (v_level IS NULL OR v_level = '') AND p_module IN ('feedback', 'warehouse') THEN
    v_level := 'view';
  END IF;

  RETURN public.perm_rank(coalesce(v_level, 'none')) >= public.perm_rank(p_min_level);
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Self-Update Guards (Prevent Privilege Escalation on Own Rows)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_user_account_self_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF public.is_workspace_admin() OR public.has_module_perm('rbac', 'manage') THEN
    RETURN NEW;
  END IF;

  IF public.has_module_perm('staff', 'manage') THEN
    IF NEW.id <> OLD.id
      OR NEW.uid <> OLD.uid
      OR NEW.email <> OLD.email
      OR NEW.role <> OLD.role
      OR NEW.is_active <> OLD.is_active
      OR NEW.permissions <> OLD.permissions
      OR NEW.admin_uids <> OLD.admin_uids
    THEN
      RAISE EXCEPTION 'Không có quyền thay đổi vai trò hoặc ma trận phân quyền.';
    END IF;
    RETURN NEW;
  END IF;

  IF auth.uid() = OLD.id THEN
    IF NEW.id <> OLD.id
      OR NEW.uid <> OLD.uid
      OR NEW.email <> OLD.email
      OR NEW.role <> OLD.role
      OR NEW.is_active <> OLD.is_active
      OR NEW.permissions <> OLD.permissions
      OR NEW.admin_uids <> OLD.admin_uids
      OR NEW.department <> OLD.department
      OR NEW.position <> OLD.position
      OR NEW.employee_code <> OLD.employee_code
      OR NEW.join_date <> OLD.join_date
      OR NEW.employment_type <> OLD.employment_type
      OR NEW.work_status <> OLD.work_status
      OR NEW.hr_notes <> OLD.hr_notes
    THEN
      RAISE EXCEPTION 'Chỉ có thể cập nhật thông tin hồ sơ cá nhân của chính mình.';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Không có quyền cập nhật tài khoản này.';
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_account_self_update ON public.user_accounts;
CREATE TRIGGER trg_guard_user_account_self_update
BEFORE UPDATE ON public.user_accounts
FOR EACH ROW
EXECUTE FUNCTION public.guard_user_account_self_update();

CREATE OR REPLACE FUNCTION public.guard_staff_directory_self_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
  THEN
    RETURN NEW;
  END IF;

  IF auth.uid() = OLD.id THEN
    IF NEW.id <> OLD.id
      OR NEW.uid <> OLD.uid
      OR NEW.role <> OLD.role
      OR NEW.is_active <> OLD.is_active
      OR NEW.department <> OLD.department
      OR NEW.position <> OLD.position
    THEN
      RAISE EXCEPTION 'Không có quyền thay đổi vai trò hoặc chức vụ trong danh bạ.';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Không có quyền cập nhật danh bạ nhân sự.';
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_staff_directory_self_update ON public.staff_directory;
CREATE TRIGGER trg_guard_staff_directory_self_update
BEFORE UPDATE ON public.staff_directory
FOR EACH ROW
EXECUTE FUNCTION public.guard_staff_directory_self_update();

-- ----------------------------------------------------------------------------
-- 10. Atomic Account Provisioning & SOP Acknowledgment RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_current_user_account()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed boolean := false;
  v_meta jsonb;
  v_display_name text;
  v_avatar_url text;
  v_root_email text;
  v_is_super boolean := false;
  v_account public.user_accounts%ROWTYPE;
  v_invite public.email_invites%ROWTYPE;
  v_admin_perms jsonb := '{
    "schedule": "manage",
    "plans": "manage",
    "barcode": "manage",
    "rbac": "manage",
    "attendance": "manage",
    "returns": "manage",
    "promotions": "manage",
    "expiry": "manage",
    "training": "manage",
    "feedback": "manage",
    "staff": "manage",
    "warehouse": "manage"
  }'::jsonb;
  v_none_perms jsonb := '{
    "schedule": "none",
    "plans": "none",
    "barcode": "none",
    "rbac": "none",
    "attendance": "none",
    "returns": "none",
    "promotions": "none",
    "expiry": "none",
    "training": "none",
    "feedback": "none",
    "staff": "none",
    "warehouse": "none"
  }'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập.';
  END IF;

  SELECT
    lower(trim(coalesce(email, ''))),
    (email_confirmed_at IS NOT NULL),
    coalesce(raw_user_meta_data, '{}'::jsonb)
  INTO v_email, v_confirmed, v_meta
  FROM auth.users
  WHERE id = v_uid;

  IF NOT coalesce(v_confirmed, false) OR v_email = '' THEN
    RAISE EXCEPTION 'Tài khoản email chưa được xác thực bởi Google.';
  END IF;

  v_display_name := left(
    coalesce(
      nullif(trim(v_meta ->> 'full_name'), ''),
      nullif(trim(v_meta ->> 'name'), ''),
      nullif(split_part(v_email, '@', 1), ''),
      'Nhân sự'
    ),
    100
  );

  v_avatar_url := coalesce(
    nullif(trim(v_meta ->> 'avatar_url'), ''),
    nullif(trim(v_meta ->> 'picture'), ''),
    ''
  );
  IF left(v_avatar_url, 8) <> 'https://' THEN
    v_avatar_url := '';
  ELSE
    v_avatar_url := left(v_avatar_url, 500);
  END IF;

  SELECT lower(trim(coalesce(root_admin_email, '')))
  INTO v_root_email
  FROM public.workspace_meta
  WHERE id = 'main';

  IF v_root_email IS NULL OR v_root_email = '' THEN
    v_root_email := 'hoangminhnguyen251020@gmail.com';
  END IF;

  v_is_super := (v_email = v_root_email);

  SELECT * INTO v_account FROM public.user_accounts WHERE id = v_uid;

  IF v_is_super THEN
    INSERT INTO public.admins (uid, granted_by)
    VALUES (v_uid, v_uid)
    ON CONFLICT (uid) DO NOTHING;

    INSERT INTO public.workspace_meta (id, member_uids, admin_uids, root_admin_email, updated_by)
    VALUES ('main', ARRAY[v_uid], ARRAY[v_uid], v_root_email, v_uid)
    ON CONFLICT (id) DO UPDATE
    SET
      member_uids = (SELECT array_agg(DISTINCT x) FROM unnest(workspace_meta.member_uids || v_uid) x),
      admin_uids = (SELECT array_agg(DISTINCT x) FROM unnest(workspace_meta.admin_uids || v_uid) x),
      root_admin_email = coalesce(nullif(workspace_meta.root_admin_email, ''), v_root_email),
      updated_by = v_uid;

    INSERT INTO public.user_accounts (
      id, uid, email, display_name, department, position, role, is_active,
      permissions, admin_uids, avatar_url, sync_email, created_by
    )
    VALUES (
      v_uid, v_uid::text, v_email, v_display_name,
      'Vận hành & Giám sát', 'Quản trị viên hệ thống',
      'admin', true, v_admin_perms, ARRAY[v_uid], v_avatar_url, v_email, v_uid
    )
    ON CONFLICT (id) DO UPDATE
    SET
      role = 'admin',
      is_active = true,
      permissions = v_admin_perms,
      admin_uids = (SELECT array_agg(DISTINCT x) FROM unnest(user_accounts.admin_uids || v_uid) x);

    INSERT INTO public.staff_directory (
      id, uid, display_name, department, position, role, is_active, avatar_url, created_by
    )
    VALUES (
      v_uid, v_uid::text, v_display_name,
      'Vận hành & Giám sát', 'Quản trị viên hệ thống',
      'admin', true, v_avatar_url, v_uid
    )
    ON CONFLICT (id) DO UPDATE
    SET role = 'admin', is_active = true;

  ELSIF NOT FOUND OR v_account.role = 'pending' THEN
    SELECT * INTO v_invite
    FROM public.email_invites
    WHERE lower(email) = v_email AND is_active = true
    LIMIT 1;

    IF FOUND THEN
      IF v_invite.role = 'admin' THEN
        INSERT INTO public.admins (uid, granted_by)
        VALUES (v_uid, v_invite.created_by)
        ON CONFLICT (uid) DO NOTHING;
      END IF;

      INSERT INTO public.user_accounts (
        id, uid, email, display_name, department, position, role, is_active,
        permissions, admin_uids, avatar_url, sync_email, created_by
      )
      VALUES (
        v_uid, v_uid::text, v_email,
        coalesce(nullif(trim(v_invite.display_name), ''), v_display_name),
        coalesce(nullif(trim(v_invite.department), ''), 'Bán hàng & Trưng bày TPCN'),
        coalesce(nullif(trim(v_invite.position), ''), 'Nhân viên vận hành'),
        v_invite.role, true, v_invite.permissions, v_invite.admin_uids,
        v_avatar_url, v_email, v_uid
      )
      ON CONFLICT (id) DO UPDATE
      SET
        display_name = coalesce(nullif(trim(v_invite.display_name), ''), user_accounts.display_name),
        department = coalesce(nullif(trim(v_invite.department), ''), user_accounts.department),
        position = coalesce(nullif(trim(v_invite.position), ''), user_accounts.position),
        role = v_invite.role,
        is_active = true,
        permissions = v_invite.permissions,
        admin_uids = v_invite.admin_uids,
        avatar_url = coalesce(nullif(user_accounts.avatar_url, ''), v_avatar_url),
        sync_email = coalesce(nullif(user_accounts.sync_email, ''), v_email);

      INSERT INTO public.staff_directory (
        id, uid, display_name, department, position, role, is_active, avatar_url, created_by
      )
      VALUES (
        v_uid, v_uid::text,
        coalesce(nullif(trim(v_invite.display_name), ''), v_display_name),
        coalesce(nullif(trim(v_invite.department), ''), 'Bán hàng & Trưng bày TPCN'),
        coalesce(nullif(trim(v_invite.position), ''), 'Nhân viên vận hành'),
        v_invite.role, true, v_avatar_url, v_uid
      )
      ON CONFLICT (id) DO UPDATE
      SET
        display_name = EXCLUDED.display_name,
        department = EXCLUDED.department,
        position = EXCLUDED.position,
        role = EXCLUDED.role,
        is_active = true;
    ELSIF v_account.id IS NULL THEN
      INSERT INTO public.user_accounts (
        id, uid, email, display_name, department, position, role, is_active,
        permissions, admin_uids, avatar_url, sync_email, created_by
      )
      VALUES (
        v_uid, v_uid::text, v_email, v_display_name, '', '', 'pending', false,
        v_none_perms, '{}', v_avatar_url, v_email, v_uid
      )
      ON CONFLICT (id) DO NOTHING;
    END IF;
  END IF;

  SELECT * INTO v_account FROM public.user_accounts WHERE id = v_uid;
  RETURN to_jsonb(v_account);
END;
$$;

CREATE OR REPLACE FUNCTION public.acknowledge_training_sop(p_sop_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.has_module_perm('training', 'view') THEN
    RAISE EXCEPTION 'Không có quyền xác nhận quy trình đào tạo.';
  END IF;

  UPDATE public.training_sops
  SET acknowledged_uids = (
    SELECT array_agg(DISTINCT x)
    FROM unnest(acknowledged_uids || v_uid) x
  )
  WHERE id = p_sop_id
    AND (is_published = true OR public.has_module_perm('training', 'edit'));

  RETURN FOUND;
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Enable Row Level Security (RLS) on All Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.workspace_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_directory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barcode_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_update_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expiry_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.training_sops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_feedback_trackers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_feedbacks ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 12. RLS Policies
-- ----------------------------------------------------------------------------

-- workspace_meta
DROP POLICY IF EXISTS workspace_meta_select ON public.workspace_meta;
CREATE POLICY workspace_meta_select ON public.workspace_meta
  FOR SELECT TO authenticated
  USING (public.is_active_member());

DROP POLICY IF EXISTS workspace_meta_write ON public.workspace_meta;
CREATE POLICY workspace_meta_write ON public.workspace_meta
  FOR ALL TO authenticated
  USING (public.is_workspace_admin())
  WITH CHECK (public.is_workspace_admin());

-- admins
DROP POLICY IF EXISTS admins_select ON public.admins;
CREATE POLICY admins_select ON public.admins
  FOR SELECT TO authenticated
  USING (uid = auth.uid() OR public.is_workspace_admin());

DROP POLICY IF EXISTS admins_write ON public.admins;
CREATE POLICY admins_write ON public.admins
  FOR ALL TO authenticated
  USING (public.is_workspace_admin())
  WITH CHECK (public.is_workspace_admin());

-- user_accounts (Strict PII + Privilege Isolation)
DROP POLICY IF EXISTS user_accounts_select ON public.user_accounts;
CREATE POLICY user_accounts_select ON public.user_accounts
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
  );

DROP POLICY IF EXISTS user_accounts_insert ON public.user_accounts;
CREATE POLICY user_accounts_insert ON public.user_accounts
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
  );

DROP POLICY IF EXISTS user_accounts_update ON public.user_accounts;
CREATE POLICY user_accounts_update ON public.user_accounts
  FOR UPDATE TO authenticated
  USING (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
    OR (id = auth.uid() AND public.is_active_member())
  )
  WITH CHECK (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
    OR (id = auth.uid() AND public.is_active_member())
  );

DROP POLICY IF EXISTS user_accounts_delete ON public.user_accounts;
CREATE POLICY user_accounts_delete ON public.user_accounts
  FOR DELETE TO authenticated
  USING (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
  );

-- email_invites
DROP POLICY IF EXISTS email_invites_all ON public.email_invites;
CREATE POLICY email_invites_all ON public.email_invites
  FOR ALL TO authenticated
  USING (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
  )
  WITH CHECK (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
  );

-- staff_directory
DROP POLICY IF EXISTS staff_directory_select ON public.staff_directory;
CREATE POLICY staff_directory_select ON public.staff_directory
  FOR SELECT TO authenticated
  USING (public.is_active_member());

DROP POLICY IF EXISTS staff_directory_insert ON public.staff_directory;
CREATE POLICY staff_directory_insert ON public.staff_directory
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
  );

DROP POLICY IF EXISTS staff_directory_update ON public.staff_directory;
CREATE POLICY staff_directory_update ON public.staff_directory
  FOR UPDATE TO authenticated
  USING (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
    OR (id = auth.uid() AND public.is_active_member())
  )
  WITH CHECK (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
    OR (id = auth.uid() AND public.is_active_member())
  );

DROP POLICY IF EXISTS staff_directory_delete ON public.staff_directory;
CREATE POLICY staff_directory_delete ON public.staff_directory
  FOR DELETE TO authenticated
  USING (
    public.is_workspace_admin()
    OR public.has_module_perm('rbac', 'manage')
    OR public.has_module_perm('staff', 'manage')
  );

-- shift_registrations
DROP POLICY IF EXISTS shift_reg_select ON public.shift_registrations;
CREATE POLICY shift_reg_select ON public.shift_registrations
  FOR SELECT TO authenticated
  USING (
    public.has_module_perm('schedule', 'view')
    OR staff_uid = auth.uid()
  );

DROP POLICY IF EXISTS shift_reg_insert ON public.shift_registrations;
CREATE POLICY shift_reg_insert ON public.shift_registrations
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_module_perm('schedule', 'manage')
    OR (public.has_module_perm('schedule', 'view') AND staff_uid = auth.uid())
  );

DROP POLICY IF EXISTS shift_reg_update ON public.shift_registrations;
CREATE POLICY shift_reg_update ON public.shift_registrations
  FOR UPDATE TO authenticated
  USING (
    public.has_module_perm('schedule', 'manage')
    OR (public.has_module_perm('schedule', 'view') AND staff_uid = auth.uid() AND status = 'pending')
  )
  WITH CHECK (
    public.has_module_perm('schedule', 'manage')
    OR (public.has_module_perm('schedule', 'view') AND staff_uid = auth.uid() AND status = 'pending')
  );

DROP POLICY IF EXISTS shift_reg_delete ON public.shift_registrations;
CREATE POLICY shift_reg_delete ON public.shift_registrations
  FOR DELETE TO authenticated
  USING (
    public.has_module_perm('schedule', 'manage')
    OR (public.has_module_perm('schedule', 'view') AND staff_uid = auth.uid() AND status = 'pending')
  );

-- work_schedules
DROP POLICY IF EXISTS work_schedules_select ON public.work_schedules;
CREATE POLICY work_schedules_select ON public.work_schedules
  FOR SELECT TO authenticated
  USING (
    public.has_module_perm('schedule', 'view')
    OR public.has_module_perm('attendance', 'view')
    OR staff_uid = auth.uid()
  );

DROP POLICY IF EXISTS work_schedules_insert ON public.work_schedules;
CREATE POLICY work_schedules_insert ON public.work_schedules
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('schedule', 'manage'));

DROP POLICY IF EXISTS work_schedules_update ON public.work_schedules;
CREATE POLICY work_schedules_update ON public.work_schedules
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('schedule', 'manage'))
  WITH CHECK (public.has_module_perm('schedule', 'manage'));

DROP POLICY IF EXISTS work_schedules_delete ON public.work_schedules;
CREATE POLICY work_schedules_delete ON public.work_schedules
  FOR DELETE TO authenticated
  USING (
    public.has_module_perm('schedule', 'manage')
    OR public.has_module_perm('attendance', 'manage')
  );

-- schedule_configs
DROP POLICY IF EXISTS schedule_configs_select ON public.schedule_configs;
CREATE POLICY schedule_configs_select ON public.schedule_configs
  FOR SELECT TO authenticated
  USING (
    public.has_module_perm('schedule', 'view')
    OR public.has_module_perm('attendance', 'view')
  );

DROP POLICY IF EXISTS schedule_configs_write ON public.schedule_configs;
CREATE POLICY schedule_configs_write ON public.schedule_configs
  FOR ALL TO authenticated
  USING (public.has_module_perm('schedule', 'manage'))
  WITH CHECK (public.has_module_perm('schedule', 'manage'));

-- attendance_logs
DROP POLICY IF EXISTS attendance_logs_select ON public.attendance_logs;
CREATE POLICY attendance_logs_select ON public.attendance_logs
  FOR SELECT TO authenticated
  USING (
    public.has_module_perm('attendance', 'view')
    OR staff_uid = auth.uid()
  );

DROP POLICY IF EXISTS attendance_logs_insert ON public.attendance_logs;
CREATE POLICY attendance_logs_insert ON public.attendance_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_member()
    AND (staff_uid = auth.uid() OR public.has_module_perm('attendance', 'edit'))
  );

DROP POLICY IF EXISTS attendance_logs_update ON public.attendance_logs;
CREATE POLICY attendance_logs_update ON public.attendance_logs
  FOR UPDATE TO authenticated
  USING (
    public.is_active_member()
    AND (staff_uid = auth.uid() OR public.has_module_perm('attendance', 'edit'))
  )
  WITH CHECK (
    public.is_active_member()
    AND (staff_uid = auth.uid() OR public.has_module_perm('attendance', 'edit'))
  );

DROP POLICY IF EXISTS attendance_logs_delete ON public.attendance_logs;
CREATE POLICY attendance_logs_delete ON public.attendance_logs
  FOR DELETE TO authenticated
  USING (public.has_module_perm('attendance', 'manage'));

-- operational_plans
DROP POLICY IF EXISTS operational_plans_select ON public.operational_plans;
CREATE POLICY operational_plans_select ON public.operational_plans
  FOR SELECT TO authenticated
  USING (public.has_module_perm('plans', 'view'));

DROP POLICY IF EXISTS operational_plans_insert ON public.operational_plans;
CREATE POLICY operational_plans_insert ON public.operational_plans
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('plans', 'edit'));

DROP POLICY IF EXISTS operational_plans_update ON public.operational_plans;
CREATE POLICY operational_plans_update ON public.operational_plans
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('plans', 'edit'))
  WITH CHECK (public.has_module_perm('plans', 'edit'));

DROP POLICY IF EXISTS operational_plans_delete ON public.operational_plans;
CREATE POLICY operational_plans_delete ON public.operational_plans
  FOR DELETE TO authenticated
  USING (public.has_module_perm('plans', 'manage'));

-- barcode_batches
DROP POLICY IF EXISTS barcode_batches_select ON public.barcode_batches;
CREATE POLICY barcode_batches_select ON public.barcode_batches
  FOR SELECT TO authenticated
  USING (public.has_module_perm('barcode', 'view'));

DROP POLICY IF EXISTS barcode_batches_insert ON public.barcode_batches;
CREATE POLICY barcode_batches_insert ON public.barcode_batches
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('barcode', 'edit'));

DROP POLICY IF EXISTS barcode_batches_update ON public.barcode_batches;
CREATE POLICY barcode_batches_update ON public.barcode_batches
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('barcode', 'edit'))
  WITH CHECK (public.has_module_perm('barcode', 'edit'));

DROP POLICY IF EXISTS barcode_batches_delete ON public.barcode_batches;
CREATE POLICY barcode_batches_delete ON public.barcode_batches
  FOR DELETE TO authenticated
  USING (public.has_module_perm('barcode', 'manage'));

-- return_cases & return_update_notices
DROP POLICY IF EXISTS return_cases_select ON public.return_cases;
CREATE POLICY return_cases_select ON public.return_cases
  FOR SELECT TO authenticated
  USING (public.has_module_perm('returns', 'view'));

DROP POLICY IF EXISTS return_cases_insert ON public.return_cases;
CREATE POLICY return_cases_insert ON public.return_cases
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('returns', 'edit'));

DROP POLICY IF EXISTS return_cases_update ON public.return_cases;
CREATE POLICY return_cases_update ON public.return_cases
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('returns', 'edit'))
  WITH CHECK (public.has_module_perm('returns', 'edit'));

DROP POLICY IF EXISTS return_cases_delete ON public.return_cases;
CREATE POLICY return_cases_delete ON public.return_cases
  FOR DELETE TO authenticated
  USING (public.has_module_perm('returns', 'manage'));

DROP POLICY IF EXISTS return_notices_select ON public.return_update_notices;
CREATE POLICY return_notices_select ON public.return_update_notices
  FOR SELECT TO authenticated
  USING (public.has_module_perm('returns', 'view'));

DROP POLICY IF EXISTS return_notices_write ON public.return_update_notices;
CREATE POLICY return_notices_write ON public.return_update_notices
  FOR ALL TO authenticated
  USING (public.has_module_perm('returns', 'edit'))
  WITH CHECK (public.has_module_perm('returns', 'edit'));

-- promotions
DROP POLICY IF EXISTS promotions_select ON public.promotions;
CREATE POLICY promotions_select ON public.promotions
  FOR SELECT TO authenticated
  USING (public.has_module_perm('promotions', 'view'));

DROP POLICY IF EXISTS promotions_insert ON public.promotions;
CREATE POLICY promotions_insert ON public.promotions
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('promotions', 'edit'));

DROP POLICY IF EXISTS promotions_update ON public.promotions;
CREATE POLICY promotions_update ON public.promotions
  FOR UPDATE TO authenticated
  USING (
    public.has_module_perm('promotions', 'manage')
    OR (public.has_module_perm('promotions', 'edit') AND status <> 'completed')
  )
  WITH CHECK (
    public.has_module_perm('promotions', 'manage')
    OR public.has_module_perm('promotions', 'edit')
  );

DROP POLICY IF EXISTS promotions_delete ON public.promotions;
CREATE POLICY promotions_delete ON public.promotions
  FOR DELETE TO authenticated
  USING (public.has_module_perm('promotions', 'manage'));

-- expiry_items
DROP POLICY IF EXISTS expiry_items_select ON public.expiry_items;
CREATE POLICY expiry_items_select ON public.expiry_items
  FOR SELECT TO authenticated
  USING (public.has_module_perm('expiry', 'view'));

DROP POLICY IF EXISTS expiry_items_insert ON public.expiry_items;
CREATE POLICY expiry_items_insert ON public.expiry_items
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('expiry', 'edit'));

DROP POLICY IF EXISTS expiry_items_update ON public.expiry_items;
CREATE POLICY expiry_items_update ON public.expiry_items
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('expiry', 'edit'))
  WITH CHECK (public.has_module_perm('expiry', 'edit'));

DROP POLICY IF EXISTS expiry_items_delete ON public.expiry_items;
CREATE POLICY expiry_items_delete ON public.expiry_items
  FOR DELETE TO authenticated
  USING (public.has_module_perm('expiry', 'manage'));

-- catalog_products & supplier_policies (Data Warehouse)
DROP POLICY IF EXISTS catalog_products_select ON public.catalog_products;
CREATE POLICY catalog_products_select ON public.catalog_products
  FOR SELECT TO authenticated
  USING (public.has_module_perm('warehouse', 'view'));

DROP POLICY IF EXISTS catalog_products_insert ON public.catalog_products;
CREATE POLICY catalog_products_insert ON public.catalog_products
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('warehouse', 'edit'));

DROP POLICY IF EXISTS catalog_products_update ON public.catalog_products;
CREATE POLICY catalog_products_update ON public.catalog_products
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('warehouse', 'edit'))
  WITH CHECK (public.has_module_perm('warehouse', 'edit'));

DROP POLICY IF EXISTS catalog_products_delete ON public.catalog_products;
CREATE POLICY catalog_products_delete ON public.catalog_products
  FOR DELETE TO authenticated
  USING (public.has_module_perm('warehouse', 'manage'));

DROP POLICY IF EXISTS supplier_policies_select ON public.supplier_policies;
CREATE POLICY supplier_policies_select ON public.supplier_policies
  FOR SELECT TO authenticated
  USING (public.has_module_perm('warehouse', 'view'));

DROP POLICY IF EXISTS supplier_policies_insert ON public.supplier_policies;
CREATE POLICY supplier_policies_insert ON public.supplier_policies
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('warehouse', 'edit'));

DROP POLICY IF EXISTS supplier_policies_update ON public.supplier_policies;
CREATE POLICY supplier_policies_update ON public.supplier_policies
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('warehouse', 'edit'))
  WITH CHECK (public.has_module_perm('warehouse', 'edit'));

DROP POLICY IF EXISTS supplier_policies_delete ON public.supplier_policies;
CREATE POLICY supplier_policies_delete ON public.supplier_policies
  FOR DELETE TO authenticated
  USING (public.has_module_perm('warehouse', 'manage'));

-- training_sops
DROP POLICY IF EXISTS training_sops_select ON public.training_sops;
CREATE POLICY training_sops_select ON public.training_sops
  FOR SELECT TO authenticated
  USING (
    public.has_module_perm('training', 'view')
    AND (is_published = true OR public.has_module_perm('training', 'edit'))
  );

DROP POLICY IF EXISTS training_sops_insert ON public.training_sops;
CREATE POLICY training_sops_insert ON public.training_sops
  FOR INSERT TO authenticated
  WITH CHECK (public.has_module_perm('training', 'edit'));

DROP POLICY IF EXISTS training_sops_update ON public.training_sops;
CREATE POLICY training_sops_update ON public.training_sops
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('training', 'edit'))
  WITH CHECK (public.has_module_perm('training', 'edit'));

DROP POLICY IF EXISTS training_sops_delete ON public.training_sops;
CREATE POLICY training_sops_delete ON public.training_sops
  FOR DELETE TO authenticated
  USING (public.has_module_perm('training', 'manage'));

-- customer_feedback_trackers (Submission Log)
DROP POLICY IF EXISTS feedback_trackers_select ON public.customer_feedback_trackers;
CREATE POLICY feedback_trackers_select ON public.customer_feedback_trackers
  FOR SELECT TO authenticated
  USING (public.is_active_member());

DROP POLICY IF EXISTS feedback_trackers_insert ON public.customer_feedback_trackers;
CREATE POLICY feedback_trackers_insert ON public.customer_feedback_trackers
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_member()
    AND staff_uid = auth.uid()
  );

DROP POLICY IF EXISTS feedback_trackers_update ON public.customer_feedback_trackers;
CREATE POLICY feedback_trackers_update ON public.customer_feedback_trackers
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('feedback', 'manage'))
  WITH CHECK (public.has_module_perm('feedback', 'manage'));

DROP POLICY IF EXISTS feedback_trackers_delete ON public.customer_feedback_trackers;
CREATE POLICY feedback_trackers_delete ON public.customer_feedback_trackers
  FOR DELETE TO authenticated
  USING (public.has_module_perm('feedback', 'manage'));

-- customer_feedbacks (Manager-Only Read for Detailed Content & Photos)
DROP POLICY IF EXISTS feedbacks_select ON public.customer_feedbacks;
CREATE POLICY feedbacks_select ON public.customer_feedbacks
  FOR SELECT TO authenticated
  USING (public.has_module_perm('feedback', 'manage'));

DROP POLICY IF EXISTS feedbacks_insert ON public.customer_feedbacks;
CREATE POLICY feedbacks_insert ON public.customer_feedbacks
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_member()
    AND staff_uid = auth.uid()
  );

DROP POLICY IF EXISTS feedbacks_update ON public.customer_feedbacks;
CREATE POLICY feedbacks_update ON public.customer_feedbacks
  FOR UPDATE TO authenticated
  USING (public.has_module_perm('feedback', 'manage'))
  WITH CHECK (public.has_module_perm('feedback', 'manage'));

DROP POLICY IF EXISTS feedbacks_delete ON public.customer_feedbacks;
CREATE POLICY feedbacks_delete ON public.customer_feedbacks
  FOR DELETE TO authenticated
  USING (public.has_module_perm('feedback', 'manage'));

-- ----------------------------------------------------------------------------
-- 13. Enable Supabase Realtime Publication (Safe Idempotent Registration)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY ARRAY[
      'workspace_meta',
      'user_accounts',
      'email_invites',
      'staff_directory',
      'shift_registrations',
      'work_schedules',
      'schedule_configs',
      'attendance_logs',
      'operational_plans',
      'barcode_batches',
      'return_cases',
      'return_update_notices',
      'promotions',
      'expiry_items',
      'catalog_products',
      'supplier_policies',
      'training_sops',
      'customer_feedback_trackers',
      'customer_feedbacks'
    ]
    LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
      END IF;
    END LOOP;
  END IF;
END;
$$;
