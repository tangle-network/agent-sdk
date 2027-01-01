import { describe, expect, it } from "vitest";
import { DISABLED } from "@daytona/sdk/v2";
import {
  DEFAULT_LIFETIME_CAP_SECONDS,
  daytonaCreateOptions,
  daytonaLifecyclePolicy,
  daytonaNetworkPolicy,
  daytonaPublicMetadata,
  daytonaSandboxPath,
  daytonaStatus,
  daytonaTimeoutSeconds,
  exceedsDefaultLifetimeCap,
  typedDaytonaError,
} from "../src/mapping.js";

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

describe("daytona lifecycle mapping", () => {
  it("maps the default 2 h bridge lifetime to a delete timeout and disables idle expiry", () => {
    expect(daytonaLifecyclePolicy(TWO_HOURS_MS)).toEqual({
      timeoutSeconds: 7200,
      onTimeout: "delete",
      idleExpirySeconds: DISABLED,
    });
  });

  it("never leaves the lifetime at the v2 platform default of 300 s", () => {
    expect(daytonaTimeoutSeconds(TWO_HOURS_MS)).toBe(7200);
    expect(daytonaTimeoutSeconds(TWO_HOURS_MS)).toBeGreaterThan(300);
  });

  it("rounds a sub-second lifetime up to one second", () => {
    expect(daytonaTimeoutSeconds(1)).toBe(1);
    expect(daytonaTimeoutSeconds(0)).toBe(1);
  });

  it("flags a lifetime above Daytona Cloud's default 24 h cap without silently clamping it", () => {
    expect(exceedsDefaultLifetimeCap(TWO_HOURS_MS)).toBe(false);
    expect(exceedsDefaultLifetimeCap(DEFAULT_LIFETIME_CAP_SECONDS * 1000)).toBe(false);
    expect(exceedsDefaultLifetimeCap((DEFAULT_LIFETIME_CAP_SECONDS + 1) * 1000)).toBe(true);
    expect(daytonaTimeoutSeconds((DEFAULT_LIFETIME_CAP_SECONDS + 60) * 1000)).toBe(DEFAULT_LIFETIME_CAP_SECONDS + 60);
  });
});

describe("daytona create mapping", () => {
  it("sends lifetime, idle, user, labels and wait budget on create", () => {
    const options = daytonaCreateOptions(
      {
        name: "box-1",
        metadata: { "tangle-bridge-run": "run-1" },
        env: { FOO: "bar" },
        lifetimeMs: TWO_HOURS_MS,
      },
      { idempotencyKey: "key-1", region: "us" },
    );
    expect(options).toMatchObject({
      user: "node",
      name: "box-1",
      labels: { "tangle-bridge-run": "run-1" },
      env: { FOO: "bar" },
      waitSeconds: 600,
      region: "us",
      idempotencyKey: "key-1",
      lifecyclePolicy: { timeoutSeconds: 7200, onTimeout: "delete", idleExpirySeconds: -1 },
    });
    expect(options.networkPolicy).toBeUndefined();
  });

  it("maps blocked and strict egress onto a v2 network policy", () => {
    expect(daytonaNetworkPolicy({ mode: "blocked", allowDomains: [] })).toEqual({ blockAll: true });
    expect(daytonaNetworkPolicy({ mode: "strict", allowDomains: ["api.example", "router.example"] })).toEqual({
      blockAll: true,
      allowDomains: ["api.example", "router.example"],
    });
    expect(daytonaNetworkPolicy({ mode: "open", allowDomains: [] })).toBeUndefined();
  });
});

describe("daytona status and paths", () => {
  it("maps v2 sandbox states onto the environment contract", () => {
    expect(daytonaStatus("started")).toBe("running");
    expect(daytonaStatus("stopped")).toBe("stopped");
    expect(daytonaStatus("paused")).toBe("stopped");
    expect(daytonaStatus("destroyed")).toBe("expired");
    expect(daytonaStatus("queued")).toBe("pending");
    expect(daytonaStatus("creating")).toBe("provisioning");
    expect(daytonaStatus("error")).toBe("failed");
    expect(daytonaStatus(undefined)).toBe("unknown");
  });

  it("resolves a relative path against the box workspace", () => {
    expect(daytonaSandboxPath("/tmp/a")).toBe("/tmp/a");
    expect(daytonaSandboxPath("notes.txt")).toBe("/home/node/workspace/notes.txt");
  });

  it("strips SDK-owned labels from public metadata", () => {
    expect(daytonaPublicMetadata({ "tangle-bridge-run": "r", "code-toolbox-language": "typescript", name: "box-1", team: "a" })).toEqual({
      "tangle-bridge-run": "r",
      team: "a",
    });
  });
});

describe("daytona errors", () => {
  it("maps v2 not-found, auth and lifetime-cap errors", () => {
    expect(typedDaytonaError("get", Object.assign(new Error("gone"), { name: "NotFoundError", statusCode: 404 })).code).toBe("not_found");
    expect(typedDaytonaError("create", Object.assign(new Error("no"), { name: "AuthenticationError", statusCode: 401 })).code).toBe("auth_failed");
    const cap = typedDaytonaError("create", Object.assign(new Error("ttl"), { name: "CreateTtlOutOfRangeError", statusCode: 400 }));
    expect(cap.code).toBe("invalid_input");
    expect(cap.message).toContain("86400");
  });
});
