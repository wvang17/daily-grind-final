# Read access needed by the custom builder for Google-managed function sources.
# This bucket is created by Cloud Functions during its first deployment.
resource "google_storage_bucket_iam_member" "function_internal_source" {
  bucket = "gcf-v2-sources-${data.google_project.current.number}-${var.region}"
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${data.terraform_remote_state.platform.outputs.builder_email}"
}
