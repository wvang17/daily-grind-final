terraform {
  required_version = ">= 1.6, < 2.0"
  required_providers {
    google = {
      source = "hashicorp/google", version = "~> 6.0"
    }
    random = {
      source = "hashicorp/random", version = "~> 3.6"
    }
    archive = {
      source = "hashicorp/archive", version = "~> 2.7"
    }

  }

}

variable "project_id" {
  type = string
}

variable "region" {
  type = string
}

variable "services_image" {
  type = string
  validation {
    condition     = can(regex("@sha256:[0-9a-f]{64}$", var.services_image))
    error_message = "Provide the services image pinned to a digest."
  }

}

variable "protect_database" {
  type    = bool
  default = true
}

provider "google" {
  project = var.project_id
  region  = var.region
}

data "terraform_remote_state" "platform" {
  backend = "local"
  config = {
    path = "${path.module}/../platform/terraform.tfstate"
  }

}

data "google_compute_network" "shop" {
  name = "daily-grind"
}

data "google_compute_subnetwork" "shop" {
  name   = "daily-grind"
  region = var.region
}

data "google_project" "current" {
  project_id = var.project_id
}

resource "google_project_service" "api" {
  for_each           = toset(["cloudfunctions.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com", "vpcaccess.googleapis.com"])
  service            = each.value
  disable_on_destroy = false
}

resource "random_password" "database" {
  length  = 32
  special = false
}

resource "google_compute_address" "database" {
  name         = "daily-grind-db"
  region       = var.region
  address_type = "INTERNAL"
  subnetwork   = data.google_compute_subnetwork.shop.id
}

resource "google_secret_manager_secret" "password" {
  secret_id = "daily-grind-db-password"
  replication {
    auto {
    }
  }
  depends_on = [google_project_service.api]
}

resource "google_secret_manager_secret_version" "password" {
  secret      = google_secret_manager_secret.password.id
  secret_data = random_password.database.result
}

resource "google_secret_manager_secret" "url" {
  secret_id = "daily-grind-db-url"
  replication {
    auto {
    }
  }
  depends_on = [google_project_service.api]
}

resource "google_secret_manager_secret_version" "url" {
  secret      = google_secret_manager_secret.url.id
  secret_data = "postgres://shop:${random_password.database.result}@${google_compute_address.database.address}:5432/shop"
}

resource "google_service_account" "db" {
  account_id = "daily-grind-database"
}

resource "google_service_account" "checkout" {
  account_id = "daily-grind-checkout"
}

resource "google_service_account" "api" {
  account_id = "daily-grind-api"
}

resource "google_secret_manager_secret_iam_member" "db_password" {
  secret_id = google_secret_manager_secret.password.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.db.email}"
}

resource "google_secret_manager_secret_iam_member" "db_url" {
  secret_id = google_secret_manager_secret.url.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.db.email}"
}

resource "google_secret_manager_secret_iam_member" "function_url" {
  secret_id = google_secret_manager_secret.url.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.checkout.email}"
}

resource "google_artifact_registry_repository_iam_member" "db_pull" {
  location   = var.region
  repository = "daily-grind"
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.db.email}"
}

resource "google_compute_disk" "database" {
  name = "daily-grind-postgres-data"
  zone = "${var.region}-a"
  type = "pd-balanced"
  size = 10
  lifecycle {
    prevent_destroy = true
  }

}

resource "google_compute_firewall" "postgres" {
  name                    = "daily-grind-postgres-private"
  network                 = data.google_compute_network.shop.id
  source_ranges           = ["10.20.0.0/16", "10.40.0.0/28"]
  target_service_accounts = [google_service_account.db.email]
  allow {
    protocol = "tcp"
    ports    = ["5432"]
  }

}

resource "google_compute_firewall" "iap" {
  name                    = "daily-grind-db-iap-ssh"
  network                 = data.google_compute_network.shop.id
  source_ranges           = ["35.235.240.0/20"]
  target_service_accounts = [google_service_account.db.email]
  allow {
    protocol = "tcp"
    ports    = ["22"]
  }

}

resource "google_compute_instance" "database" {
  name                = "daily-grind-database"
  zone                = "${var.region}-a"
  machine_type        = "e2-small"
  deletion_protection = var.protect_database
  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 10
    }
  }
  attached_disk {
    source      = google_compute_disk.database.id
    device_name = "postgres-data"
  }
  network_interface {
    subnetwork = data.google_compute_subnetwork.shop.id
    network_ip = google_compute_address.database.address
    # Outbound package/image downloads. No public database/SSH firewall rule exists.
    access_config {
    }

  }
  service_account {
    email  = google_service_account.db.email
    scopes = ["cloud-platform"]
  }
  metadata = {
    enable-oslogin = "TRUE"
  }
  metadata_startup_script = templatefile("${path.module}/database-startup.sh.tftpl", {
    project          = var.project_id,
    password_version = google_secret_manager_secret_version.password.name,
    url_version      = google_secret_manager_secret_version.url.name,
    image            = var.services_image,
    registry         = "${var.region}-docker.pkg.dev"
    }
  )
  depends_on = [google_secret_manager_secret_iam_member.db_password, google_secret_manager_secret_iam_member.db_url, google_artifact_registry_repository_iam_member.db_pull]
}

resource "google_vpc_access_connector" "checkout" {
  name          = "daily-grind-checkout"
  region        = var.region
  network       = data.google_compute_network.shop.name
  ip_cidr_range = "10.40.0.0/28"
  machine_type  = "e2-micro"
  min_instances = 2
  max_instances = 3
  depends_on    = [google_project_service.api]
}

resource "google_storage_bucket" "function_source" {
  name                        = "${var.project_id}-daily-grind-function"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = true
}

data "archive_file" "checkout" {
  type        = "zip"
  output_path = "${path.module}/checkout-source.zip"
  dynamic "source" {
    for_each = setunion(toset(["package.json", "package-lock.json"]), fileset("${path.module}/../..", "services/*.js"))
    content {
      content  = file("${path.module}/../../${source.value}")
      filename = source.value
    }

  }

}

resource "google_storage_bucket_object" "checkout" {
  name   = "checkout-${data.archive_file.checkout.output_sha256}.zip"
  bucket = google_storage_bucket.function_source.name
  source = data.archive_file.checkout.output_path
}

resource "google_cloudfunctions2_function" "checkout" {
  name     = "daily-grind-checkout"
  location = var.region
  build_config {
    runtime           = "nodejs22"
    entry_point       = "checkout"
    service_account   = "projects/${var.project_id}/serviceAccounts/${data.terraform_remote_state.platform.outputs.builder_email}"
    docker_repository = "projects/${var.project_id}/locations/${var.region}/repositories/daily-grind"
    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.checkout.name
      }
    }

  }
  service_config {
    available_memory   = "256M"
    timeout_seconds    = 30
    min_instance_count = 0
    max_instance_count = 3
    # Fractional CPU at 256 MiB requires one request per instance.
    max_instance_request_concurrency = 1
    service_account_email            = google_service_account.checkout.email
    vpc_connector                    = google_vpc_access_connector.checkout.id
    vpc_connector_egress_settings    = "PRIVATE_RANGES_ONLY"
    environment_variables = {
      DB_POOL_SIZE = "3"
    }
    secret_environment_variables {
      key        = "DATABASE_URL"
      project_id = var.project_id
      secret     = google_secret_manager_secret.url.secret_id
      version    = google_secret_manager_secret_version.url.version
    }

  }
  depends_on = [google_project_service.api, google_secret_manager_secret_iam_member.function_url, google_storage_bucket_iam_member.build_source]
}

resource "google_storage_bucket_iam_member" "build_source" {
  bucket = google_storage_bucket.function_source.name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${data.terraform_remote_state.platform.outputs.builder_email}"
}

resource "google_cloud_run_service_iam_member" "invoke" {
  location = var.region
  service  = google_cloudfunctions2_function.checkout.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.api.email}"
}

resource "google_service_account_iam_member" "api_workload" {
  service_account_id = google_service_account.api.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.project_id}.svc.id.goog[daily-grind/api]"
}

output "checkout_url" {
  value = google_cloudfunctions2_function.checkout.service_config[0].uri
}

output "api_service_account" {
  value = google_service_account.api.email
}

output "database_url" {
  value     = google_secret_manager_secret_version.url.secret_data
  sensitive = true
}

output "database_vm" {
  value = google_compute_instance.database.name
}

output "database_zone" {
  value = google_compute_instance.database.zone
}
