# Coffee Webshop — CMPE 48A Cloud Computing

A coffee-accessory webshop on Google Cloud Platform (GCP), with application code, Terraform deployment files, and Locust tests.

**Authors:** Jacob Benedictus Søgaard Nielsen and William Vang.

**[Demonstration video](https://www.youtube.com/watch?v=Ft6adN_G3pw).** Billing was disabled after recording; the original website is offline. Run locally or deploy a new copy below.

## Architecture and files

- **Frontend:** two Nginx pods serve the website and proxy API requests.
- **API:** Node.js on GKE Autopilot, scaling from 1–3 pods at a 60% CPU target relative to requested CPU.
- **Database:** PostgreSQL 16 on a dedicated VM with persistent storage.
- **Checkout:** a serverless Google Cloud Functions v2 function, called through authenticated HTTPS and connected privately to PostgreSQL.

Checkout saves orders and reduces stock transactionally; idempotency keys prevent duplicate purchases on retries. Cart additions do not reserve stock. No payments or emails are sent.

| Directory | Contents |
| --- | --- |
| `frontend/`, `services/`, `database/` | Website, API/function code, and SQL migrations |
| `infra/` | Terraform: `platform`, `backend`, `frontend`, and `api` |
| `local/` | Configuration for Compose and the deployed frontend |
| `loadtest/`, `tests/` | Locust scripts, resource sampler, and backend tests |

## Run locally

Install Docker with Docker Compose, start Docker, and run:

```bash
git clone https://github.com/wvang17/daily-grind-final.git
cd daily-grind-final
docker compose up -d --build
```

Open **http://localhost:8080**. Compose starts all services and applies database migrations. Private-repository access requires an authorised GitHub account.

To stop the local application while keeping its data:

```bash
docker compose down
```

### Backend tests

With the local database running, install Node.js 22 or later and run:

```bash
npm ci
TEST_DATABASE_URL='postgres://shop:local-development-only@127.0.0.1:54329/shop' npm test
```

Tests use a temporary schema on local PostgreSQL. The password above is local-only.

## Deploy a new copy on GCP

Use **Cloud Shell**, a dedicated billing-enabled project, and an account permitted to enable APIs and manage IAM and infrastructure. Required tools: Git, Google Cloud CLI, kubectl, the GKE authentication plugin, and Terraform (deployment version: **1.17.2**).

Run commands from the repository root, review each plan, and continue only after the preceding step succeeds. Cloud Shell provides credentials when authorised.

**For an existing deployment, retain its original Terraform state.** These configurations use local state; keep one authoritative copy, preserve it between sessions, and never commit state or plans containing credentials.

### 1. Clone and set the project

```bash
git clone https://github.com/wvang17/daily-grind-final.git
cd daily-grind-final

export SHOP_PROJECT_ID="REPLACE_WITH_YOUR_PROJECT_ID"
export SHOP_REGION="europe-west8"
export TF_VAR_project_id="$SHOP_PROJECT_ID"
export TF_VAR_region="$SHOP_REGION"

gcloud config set project "$SHOP_PROJECT_ID"
gcloud billing projects describe "$SHOP_PROJECT_ID"
gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com \
  --project "$SHOP_PROJECT_ID"
```

Confirm `billingEnabled: true`. Authorise Cloud Shell if prompted.

<details>
<summary>If needed: install Terraform in Cloud Shell</summary>

```bash
mkdir -p "$HOME/.local/bin"
SHOP_TF_TMP="$(mktemp -d)"
(
  set -e
  cd "$SHOP_TF_TMP"
  curl -fsSLO https://releases.hashicorp.com/terraform/1.17.2/terraform_1.17.2_linux_amd64.zip
  curl -fsSLO https://releases.hashicorp.com/terraform/1.17.2/terraform_1.17.2_SHA256SUMS
  sha256sum --ignore-missing --check terraform_1.17.2_SHA256SUMS
  unzip -o terraform_1.17.2_linux_amd64.zip
  install -m 755 terraform "$HOME/.local/bin/terraform"
)
export PATH="$HOME/.local/bin:$PATH"
hash -r
terraform version
```

</details>

### 2. Create the platform

```bash
terraform -chdir=infra/platform init
terraform -chdir=infra/platform validate
terraform -chdir=infra/platform plan -out=platform.tfplan
terraform -chdir=infra/platform apply platform.tfplan
```

Cluster creation can take several minutes.

### 3. Build both container images

```bash
export SHOP_BUILDER="$(terraform -chdir=infra/platform output -raw builder_email)"
export SHOP_SOURCE_BUCKET="$(terraform -chdir=infra/platform output -raw source_bucket)"
export SHOP_FRONTEND_BASE="$(terraform -chdir=infra/platform output -raw image_base)"
export SHOP_SERVICES_BASE="$SHOP_REGION-docker.pkg.dev/$SHOP_PROJECT_ID/daily-grind/services"
export SHOP_TAG="submission-$(date -u +%Y%m%d-%H%M%S)"

gcloud builds submit ./frontend \
  --project "$SHOP_PROJECT_ID" --region "$SHOP_REGION" \
  --config cloudbuild.yaml \
  --service-account "projects/$SHOP_PROJECT_ID/serviceAccounts/$SHOP_BUILDER" \
  --gcs-source-staging-dir "gs://$SHOP_SOURCE_BUCKET/source" \
  --substitutions "_IMAGE=$SHOP_FRONTEND_BASE:$SHOP_TAG"

gcloud builds submit . \
  --project "$SHOP_PROJECT_ID" --region "$SHOP_REGION" \
  --config cloudbuild-services.yaml --ignore-file .gcloudignore \
  --service-account "projects/$SHOP_PROJECT_ID/serviceAccounts/$SHOP_BUILDER" \
  --gcs-source-staging-dir "gs://$SHOP_SOURCE_BUCKET/source" \
  --substitutions "_IMAGE=$SHOP_SERVICES_BASE:$SHOP_TAG"
```

After both builds succeed, obtain their immutable digests:

```bash
export SHOP_FRONTEND_DIGEST="$(gcloud artifacts docker images describe "$SHOP_FRONTEND_BASE:$SHOP_TAG" \
  --project "$SHOP_PROJECT_ID" --format='value(image_summary.digest)')"
export SHOP_SERVICES_DIGEST="$(gcloud artifacts docker images describe "$SHOP_SERVICES_BASE:$SHOP_TAG" \
  --project "$SHOP_PROJECT_ID" --format='value(image_summary.digest)')"
export TF_VAR_image="$SHOP_FRONTEND_BASE@$SHOP_FRONTEND_DIGEST"
export TF_VAR_services_image="$SHOP_SERVICES_BASE@$SHOP_SERVICES_DIGEST"
```

### 4. Deploy the frontend initially in demo mode

This creates the namespace needed by the API; step 7 enables the real backend.

```bash
gcloud container clusters get-credentials daily-grind \
  --region "$SHOP_REGION" --project "$SHOP_PROJECT_ID"
export TF_VAR_kube_context="gke_${SHOP_PROJECT_ID}_${SHOP_REGION}_daily-grind"
export TF_VAR_api_enabled=false

terraform -chdir=infra/frontend init
terraform -chdir=infra/frontend plan -out=frontend.tfplan
terraform -chdir=infra/frontend apply frontend.tfplan
```

### 5. Deploy the database and checkout function

```bash
terraform -chdir=infra/backend init
terraform -chdir=infra/backend validate
terraform -chdir=infra/backend plan -out=backend.tfplan
terraform -chdir=infra/backend apply backend.tfplan
```

<details>
<summary>If needed: recover function source-bucket permissions</summary>

A first deployment may fail while Google's internal source bucket is created or its reader permission is missing. Once the function deployment attempt has created the bucket, apply its permission and retry:

```bash
terraform -chdir=infra/backend plan \
  -target=google_storage_bucket_iam_member.function_internal_source \
  -out=function-access.tfplan
terraform -chdir=infra/backend apply function-access.tfplan

terraform -chdir=infra/backend plan -out=backend-retry.tfplan
terraform -chdir=infra/backend apply backend-retry.tfplan
```

Targeting is for this recovery only; finish with the full plan/apply. If the bucket remains missing or the error differs, inspect it before continuing. IAM changes may take time to propagate.

</details>

Check that VM startup and database migrations complete successfully:

```bash
gcloud compute ssh daily-grind-database \
  --zone "${SHOP_REGION}-a" --project "$SHOP_PROJECT_ID" --tunnel-through-iap \
  --command='sudo journalctl -u google-startup-scripts.service --no-pager -n 100'
```

SSH requires IAP and OS Login permissions. Resolve startup errors before continuing.

### 6. Deploy the API and autoscaling

```bash
terraform -chdir=infra/api init
terraform -chdir=infra/api validate
terraform -chdir=infra/api plan -out=api.tfplan
terraform -chdir=infra/api apply api.tfplan

kubectl -n daily-grind rollout status deployment/api --timeout=20m
kubectl -n daily-grind get hpa api
```

### 7. Connect the frontend to the API

```bash
export TF_VAR_api_enabled=true
terraform -chdir=infra/frontend plan -out=frontend-api.tfplan
terraform -chdir=infra/frontend apply frontend-api.tfplan

kubectl -n daily-grind rollout status deployment/frontend --timeout=20m
export SHOP_URL="$(terraform -chdir=infra/frontend output -raw url)"
printf '%s\n' "$SHOP_URL"
curl --fail --max-time 20 "$SHOP_URL/healthz"
curl --fail --max-time 20 "$SHOP_URL/api/products"
```

Open the printed URL and place a demo order with fictional details. Reload to verify persistent stock reduction. Test checkout through the website; the function URL requires IAM authentication.

## Run Locust

On a local computer with Python 3.11+, from the repository root:

```bash
python3 -m venv .venv-locust
source .venv-locust/bin/activate
pip install -r loadtest/requirements.txt

SHOP_WORKLOAD=browse locust -f loadtest/locustfile.py --host http://REPLACE_WITH_FRONTEND_IP
```

Open **http://localhost:8089** and set users and spawn rate. Browsing loads the storefront once and repeats catalogue requests with 1–3 second waits. It does not test checkout or full browser rendering.

Example: 50 users, spawning five per second, for five minutes:

```bash
mkdir -p loadtest/results
SHOP_WORKLOAD=browse locust -f loadtest/locustfile.py --host http://REPLACE_WITH_FRONTEND_IP \
  --headless -u 50 -r 5 -t 5m \
  --csv loadtest/results/browse-50 --html loadtest/results/browse-50.html
```

In a second terminal with cluster credentials, set `SHOP_PROJECT_ID` and `SHOP_REGION`, then collect CPU, memory, and scaling observations:

```bash
python3 loadtest/monitor.py \
  --context "gke_${SHOP_PROJECT_ID}_${SHOP_REGION}_daily-grind" \
  --interval 10 --output loadtest/results/resources.jsonl
```

Press Ctrl+C to stop sampling. For comparisons, keep ramp policies and durations consistent, record initial pod counts, and repeat runs.

Optional checkout traffic: prefix Locust with `SHOP_WORKLOAD=mixed SHOP_ALLOW_CHECKOUT=1`. This uses 9:1 catalogue-to-checkout task weights and consumes stored inventory.

## Troubleshooting and cleanup

- Inspect `kubectl -n daily-grind get pods,services`, `kubectl -n daily-grind get events`, and `kubectl -n daily-grind logs deployment/api`.
- For `ImagePullBackOff`, check image digests and registry access for the actual node identity. HPA metrics may initially show `<unknown>`.
- New Cloud Shell sessions require re-exporting deployment variables, including image digests, kube context, and `TF_VAR_api_enabled=true` for the final setup.
- Monitor project billing. The VM, disks, GKE workloads, load balancer, and VPC connector incur costs; budget alerts do not cap spending. The connector retains at least two instances when idle.
- After saving required data, remove the deployment or shut down its dedicated project. VM deletion protection and disk `prevent_destroy` require deliberate review before Terraform cleanup. Keep state until cleanup is complete. Disabling billing can remove resources and is not a reliable pause/resume mechanism.

Limitations: public HTTP, one database VM, no automated backups, shared API/function database credentials, and local Terraform state. Use fictional customer details. A persistent disk is not a backup.
