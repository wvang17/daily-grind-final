terraform {
  required_version = ">= 1.6, < 2.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

variable "project_id" {
  description = "Existing GCP project ID with billing linked."
  type        = string
}

variable "region" {
  description = "Keep the cluster and registry together."
  type        = string
  default     = "europe-west8"
}

locals {
  name = "daily-grind"
  services = toset([
    "serviceusage.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "container.googleapis.com",
    "artifactregistry.googleapis.com",
    "iam.googleapis.com",
    "cloudbuild.googleapis.com",
    "storage.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com"
  ])
}

resource "google_project_service" "required" {
  for_each           = local.services
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_compute_network" "shop" {
  name                    = local.name
  auto_create_subnetworks = false
  depends_on              = [google_project_service.required]
}

resource "google_compute_subnetwork" "shop" {
  name                     = local.name
  region                   = var.region
  network                  = google_compute_network.shop.id
  ip_cidr_range            = "10.10.0.0/24"
  private_ip_google_access = true
  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = "10.20.0.0/16"
  }
  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = "10.30.0.0/20"
  }
}

resource "google_artifact_registry_repository" "images" {
  location      = var.region
  repository_id = local.name
  format        = "DOCKER"
  depends_on    = [google_project_service.required]
}

resource "google_service_account" "nodes" {
  account_id   = "daily-grind-nodes"
  display_name = "Daily Grind GKE nodes"
  depends_on   = [google_project_service.required]
}

resource "google_project_iam_member" "node_baseline" {
  project = var.project_id
  role    = "roles/container.defaultNodeServiceAccount"
  member  = "serviceAccount:${google_service_account.nodes.email}"
}

resource "google_artifact_registry_repository_iam_member" "node_pull" {
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.nodes.email}"
}

# Explicit build identity avoids dependence on changing default Cloud Build identities.
resource "google_service_account" "builder" {
  account_id   = "daily-grind-builder"
  display_name = "Daily Grind image builder"
  depends_on   = [google_project_service.required]
}

resource "google_artifact_registry_repository_iam_member" "build_push" {
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.builder.email}"
}

resource "google_project_iam_member" "build_logs" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.builder.email}"
}

resource "google_container_cluster" "shop" {
  name                = local.name
  location            = var.region
  enable_autopilot    = true
  deletion_protection = false # Disposable course environment; enables documented teardown.
  network             = google_compute_network.shop.id
  subnetwork          = google_compute_subnetwork.shop.id
  release_channel {
    channel = "REGULAR"
  }
  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }
  depends_on = [google_project_iam_member.node_baseline, google_artifact_registry_repository_iam_member.node_pull]
}

output "project_id" { value = var.project_id }
output "region" { value = var.region }
output "cluster_name" { value = google_container_cluster.shop.name }
output "image_base" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}/frontend"
}
output "builder_email" { value = google_service_account.builder.email }

# Keep uploaded build contexts in a dedicated bucket with short retention.
resource "google_storage_bucket" "source" {
  name                        = "${var.project_id}-daily-grind-source"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = true # Contains disposable build contexts only.
  lifecycle_rule {
    condition { age = 1 }
    action { type = "Delete" }
  }
  depends_on = [google_project_service.required]
}

resource "google_storage_bucket_iam_member" "build_source" {
  bucket = google_storage_bucket.source.name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.builder.email}"
}

output "source_bucket" { value = google_storage_bucket.source.name }
