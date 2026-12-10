"""Read-only Kubernetes sampler. Ctrl+C stops it; JSONL is retained."""
import argparse
import datetime
import json
import subprocess
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--output", required=True)
parser.add_argument("--context", default="gke_daily-grind-term-project_europe-west8_daily-grind")
parser.add_argument("--interval", type=float, default=10)
args = parser.parse_args()
if args.interval < 5:
    parser.error("interval must be at least 5 seconds")
Path(args.output).parent.mkdir(parents=True, exist_ok=True)
commands = {
    "deployment": ["get", "deployment", "api", "-o", "json"],
    "hpa": ["get", "hpa", "api", "-o", "json"],
    "pod_usage": ["top", "pods", "-l", "app=api", "--no-headers"],
}
try:
    with open(args.output, "a", buffering=1) as output:
        while True:
            start = time.monotonic()
            record = {"timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()}
            for name, command in commands.items():
                try:
                    result = subprocess.run(["kubectl", "--context", args.context, "-n", "daily-grind", *command],
                                            capture_output=True, text=True, timeout=8)
                    if result.returncode:
                        record[name] = {"error": result.stderr.strip()}
                    else:
                        record[name] = json.loads(result.stdout) if name != "pod_usage" else result.stdout.strip()
                except (subprocess.TimeoutExpired, FileNotFoundError, json.JSONDecodeError) as error:
                    record[name] = {"error": str(error)}
            output.write(json.dumps(record) + "\n")
            time.sleep(max(0, args.interval - (time.monotonic() - start)))
except KeyboardInterrupt:
    print("Monitoring stopped. Results saved to", args.output)
