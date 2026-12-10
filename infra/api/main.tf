terraform {
  required_version = ">= 1.6, < 2.0"
  required_providers {
    kubernetes = {
      source = "hashicorp/kubernetes", version = "~> 2.38"
    }

  }

}

variable "kube_context" {
  type = string
}

variable "services_image" {
  type = string
  validation {
    condition     = can(regex("@sha256:[0-9a-f]{64}$", var.services_image))
    error_message = "Pin the services image to a digest."
  }

}

provider "kubernetes" {
  config_path    = pathexpand("~/.kube/config")
  config_context = var.kube_context
}

data "terraform_remote_state" "backend" {
  backend = "local"
  config = {
    path = "${path.module}/../backend/terraform.tfstate"
  }

}

resource "kubernetes_service_account_v1" "api" {
  metadata {
    name      = "api"
    namespace = "daily-grind"
    annotations = {
      "iam.gke.io/gcp-service-account" = data.terraform_remote_state.backend.outputs.api_service_account
    }

  }

}

resource "kubernetes_secret_v1" "database" {
  metadata {
    name      = "api-database"
    namespace = "daily-grind"
  }
  data = {
    DATABASE_URL = data.terraform_remote_state.backend.outputs.database_url
  }

}

resource "kubernetes_deployment_v1" "api" {
  metadata {
    name      = "api"
    namespace = "daily-grind"
  }
  lifecycle {
    # HPA owns replicas; preserve GKE-injected pod settings as before.
    ignore_changes = [
      spec[0].replicas,
      spec[0].template[0].spec[0].security_context,
      spec[0].template[0].spec[0].container[0].security_context,
      spec[0].template[0].spec[0].toleration,
    ]
  }
  spec {
    replicas = 1
    selector {
      match_labels = {
        app = "api"
      }
    }
    template {
      metadata {
        labels = {
          app = "api"
        }
      }
      spec {
        service_account_name = kubernetes_service_account_v1.api.metadata[0].name
        container {
          name  = "api"
          image = var.services_image
          port {
            container_port = 8081
          }
          env {
            name  = "CHECKOUT_URL"
            value = data.terraform_remote_state.backend.outputs.checkout_url
          }
          env {
            name = "DATABASE_URL"
            value_from {
              secret_key_ref {
                name = kubernetes_secret_v1.database.metadata[0].name
                key  = "DATABASE_URL"
              }
            }
          }
          resources {
            requests = {
              cpu = "250m", memory = "512Mi", ephemeral-storage = "1Gi"
            }
            limits = {
              cpu = "250m", memory = "512Mi", ephemeral-storage = "1Gi"
            }

          }
          readiness_probe {
            http_get {
              path = "/readyz"
              port = 8081
            }
            initial_delay_seconds = 5
            period_seconds        = 5
          }
          liveness_probe {
            http_get {
              path = "/healthz"
              port = 8081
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

resource "kubernetes_service_v1" "api" {
  lifecycle {
    ignore_changes = [metadata[0].annotations["cloud.google.com/neg"]]
  }

  metadata {
    name      = "api"
    namespace = "daily-grind"
  }
  spec {
    selector = {
      app = "api"
    }
    port {
      port        = 8081
      target_port = 8081
    }

  }

}
