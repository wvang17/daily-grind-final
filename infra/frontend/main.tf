terraform {
  required_version = ">= 1.6, < 2.0"
  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.38"
    }
  }
}

# Configure credentials with gcloud container clusters get-credentials first.
provider "kubernetes" {
  config_path    = pathexpand("~/.kube/config")
  config_context = var.kube_context
}

variable "kube_context" {
  description = "Explicit GKE kubeconfig context to avoid deploying into another cluster."
  type        = string
}

variable "image" {
  description = "Artifact Registry image URI pinned to a sha256 digest."
  type        = string
  validation {
    condition     = can(regex("@sha256:[0-9a-f]{64}$", var.image))
    error_message = "Use an immutable image URI ending in @sha256:<64 hex characters>."
  }
}

resource "kubernetes_namespace_v1" "shop" {
  metadata { name = "daily-grind" }
}

resource "kubernetes_deployment_v1" "frontend" {
  # Preserve settings injected by GKE Autopilot admission.
  lifecycle {
    ignore_changes = [
      spec[0].template[0].spec[0].security_context,
      spec[0].template[0].spec[0].container[0].security_context,
      spec[0].template[0].spec[0].toleration,
    ]
  }

  metadata {
    name      = "frontend"
    namespace = kubernetes_namespace_v1.shop.metadata[0].name
  }
  spec {
    replicas = 2
    selector { match_labels = { app = "frontend" } }
    template {
      metadata { labels = { app = "frontend" } }
      spec {
        automount_service_account_token = false
        dynamic "volume" {
          for_each = var.api_enabled ? [1] : []
          content {
            name = "api-config"
            config_map { name = kubernetes_config_map_v1.api_frontend[0].metadata[0].name }
          }
        }
        container {
          name  = "frontend"
          image = var.image
          dynamic "volume_mount" {
            for_each = var.api_enabled ? {
              "config.js"  = "/etc/nginx/shop-config.js"
              "nginx.conf" = "/etc/nginx/conf.d/default.conf"
            } : {}
            content {
              name       = "api-config"
              sub_path   = volume_mount.key
              mount_path = volume_mount.value
              read_only  = true
            }
          }
          port { container_port = 8080 }
          resources {
            requests = { cpu = "250m", memory = "512Mi", ephemeral-storage = "1Gi" }
            limits   = { cpu = "250m", memory = "512Mi", ephemeral-storage = "1Gi" }
          }
          readiness_probe {
            http_get {
              path = "/healthz"
              port = 8080
            }
            initial_delay_seconds = 3
            period_seconds        = 5
          }
          liveness_probe {
            http_get {
              path = "/healthz"
              port = 8080
            }
            initial_delay_seconds = 10
            period_seconds        = 10
          }
        }
      }
    }
  }
  timeouts {
    create = "20m"
    update = "20m"
  }
}

# First milestone: public HTTP demo. Later replace this with shared HTTPS Ingress
# routing / to frontend and /api/* to the API; do not add a second public LB.
resource "kubernetes_service_v1" "frontend" {
  lifecycle {
    ignore_changes = [
      metadata[0].annotations["cloud.google.com/neg"],
      metadata[0].annotations["networking.gke.io/target-pool"],
    ]
  }

  metadata {
    name      = "frontend"
    namespace = kubernetes_namespace_v1.shop.metadata[0].name
  }
  spec {
    selector = { app = "frontend" }
    type     = "LoadBalancer"
    port {
      port        = 80
      target_port = 8080
    }
  }
  wait_for_load_balancer = true
  timeouts { create = "20m" }
}

output "url" {
  value = "http://${kubernetes_service_v1.frontend.status[0].load_balancer[0].ingress[0].ip}"
}

variable "api_enabled" {
  description = "Enable real API mode only after the API Deployment is ready."
  type        = bool
  default     = false
}
resource "kubernetes_config_map_v1" "api_frontend" {
  count = var.api_enabled ? 1 : 0
  metadata {
    name      = "frontend-api-config"
    namespace = kubernetes_namespace_v1.shop.metadata[0].name
  }
  data = {
    "config.js"  = file("${path.module}/../../local/config.js")
    "nginx.conf" = file("${path.module}/../../local/nginx.conf")
  }
}
