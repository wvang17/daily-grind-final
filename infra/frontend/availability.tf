# Keep at least one frontend available during voluntary evictions.
# This does not prevent node failures or overload-related probe failures.
resource "kubernetes_pod_disruption_budget_v1" "frontend" {
  metadata {
    name      = "frontend"
    namespace = kubernetes_namespace_v1.shop.metadata[0].name
  }
  spec {
    min_available = "1"
    selector {
      match_labels = {
        app = "frontend"
      }
    }
  }
}
