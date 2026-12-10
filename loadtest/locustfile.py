"""Start read-only. Mixed checkout requires an explicit environment opt-in."""
import os
import random
import uuid
from locust import HttpUser, between, events

WORKLOAD = os.environ.get("SHOP_WORKLOAD", "browse")
if WORKLOAD not in ("browse", "mixed"):
    raise ValueError("SHOP_WORKLOAD must be browse or mixed")
if WORKLOAD == "mixed" and os.environ.get("SHOP_ALLOW_CHECKOUT") != "1":
    raise ValueError("Mixed tests create persistent orders. Set SHOP_ALLOW_CHECKOUT=1 explicitly.")


def catalogue(user):
    with user.client.get("/api/products", name="GET catalogue", timeout=15, catch_response=True) as response:
        if response.status_code != 200:
            response.failure(f"Catalogue HTTP {response.status_code}")
            return
        try:
            products = response.json()["products"]
            assert isinstance(products, list) and products
            assert all(isinstance(p.get("id"), str) and isinstance(p.get("stock"), int)
                       and p["stock"] >= 0 and isinstance(p.get("priceCents"), int) for p in products)
        except (ValueError, KeyError, TypeError, AssertionError):
            response.failure("Invalid catalogue JSON")
            return
        user.products = products


def checkout(user):
    available = [p for p in user.products if p["stock"] > 0]
    if not available:
        # Report stock exhaustion as a failure, not a successful purchase.
        catalogue(user)
        available = [p for p in user.products if p["stock"] > 0]
        if not available:
            user.environment.events.request.fire(request_type="BUSINESS", name="No inventory for checkout",
                response_time=0, response_length=0, exception=RuntimeError("Restock before the next checkout experiment"), context={})
            return
    product = random.choice(available)
    with user.client.post("/api/orders", name="POST checkout", timeout=30,
            headers={"Idempotency-Key": str(uuid.uuid4())},
            json={"customer": {"name": "Locust Test", "email": "loadtest@example.com"},
                  "items": [{"productId": product["id"], "quantity": 1}]},
            catch_response=True) as response:
        if response.status_code not in (200, 201):
            # 409 is a business rejection; keep it visible in failures/CSV.
            response.failure(f"Checkout HTTP {response.status_code}")
            return
        try:
            assert isinstance(response.json()["orderId"], str) and response.json()["orderId"]
        except (ValueError, KeyError, TypeError, AssertionError):
            response.failure("Missing order confirmation")


class Shopper(HttpUser):
    wait_time = between(1, 3)
    tasks = {catalogue: 9, checkout: 1} if WORKLOAD == "mixed" else {catalogue: 1}

    def on_start(self):
        self.products = []
        # One page load per session; repeated tasks exercise the actual SQL API.
        with self.client.get("/", name="GET storefront", timeout=15, catch_response=True) as response:
            if response.status_code != 200 or "daily grind" not in response.text:
                response.failure(f"Invalid storefront (HTTP {response.status_code})")
        catalogue(self)


@events.test_start.add_listener
def report_workload(environment, **kwargs):
    import logging
    logging.info("Daily Grind workload=%s; think time=1–3s; timeout=15s reads/30s checkout", WORKLOAD)
