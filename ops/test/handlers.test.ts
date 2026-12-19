/**
 * Handler tests with mocked AWS clients: no AWS account needed.
 * DynamoDB is replaced by a tiny in-memory table that understands the
 * Put/Get/Update/Query calls these handlers make.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockClient } from "aws-sdk-client-mock";
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { SFNClient, SendTaskSuccessCommand } from "@aws-sdk/client-sfn";

process.env.EVENT_BUS_NAME = "kohra-bus-test";
process.env.INCIDENTS_TABLE = "kohra-incidents";
process.env.PATROL_TOPIC_ARN = "arn:aws:sns:ap-south-1:123456789012:kohra-patrol-alerts";
process.env.ALERTS_FROM_EMAIL = "alerts@example.com";

const ddbMock = mockClient(DynamoDBDocumentClient);
const ebMock = mockClient(EventBridgeClient);
const snsMock = mockClient(SNSClient);
const sesMock = mockClient(SESv2Client);
const sfnMock = mockClient(SFNClient);

let rows: Map<string, Record<string, any>>;

function installFakeTable() {
  ddbMock.on(PutCommand).callsFake((i) => {
    rows.set(i.Item.incidentId, structuredClone(i.Item));
    return {};
  });
  ddbMock.on(GetCommand).callsFake((i) => {
    const row = rows.get(i.Key.incidentId);
    return { Item: row ? structuredClone(row) : undefined };
  });
  ddbMock.on(QueryCommand).callsFake((i) => {
    const pk = i.ExpressionAttributeValues[":pk"];
    const since = i.ExpressionAttributeValues[":since"];
    return { Items: [...rows.values()].filter((r) => r.gsiPk === pk && r.ts >= since) };
  });
  ddbMock.on(UpdateCommand).callsFake((i) => {
    const row = rows.get(i.Key.incidentId) ?? { incidentId: i.Key.incidentId };
    const v = i.ExpressionAttributeValues;
    row.steps = [...(row.steps ?? []), ...v[":s"]];
    row.status = v[":status"];
    Object.entries(i.ExpressionAttributeNames ?? {}).forEach(([alias, name]) => {
      const m = /^#x(\d+)$/.exec(alias);
      if (m) row[name as string] = v[`:x${m[1]}`];
    });
    if (String(i.UpdateExpression).includes("REMOVE taskToken")) delete row.taskToken;
    rows.set(i.Key.incidentId, row);
    return {};
  });
}

const emitted = () =>
  ebMock.commandCalls(PutEventsCommand).map((c) => {
    const e = c.args[0].input.Entries![0]!;
    return { source: e.Source, type: e.DetailType, detail: JSON.parse(e.Detail!) };
  });

beforeEach(() => {
  rows = new Map();
  [ddbMock, ebMock, snsMock, sesMock, sfnMock].forEach((m) => m.reset());
  installFakeTable();
  ebMock.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: "1" }] });
  snsMock.on(PublishCommand).resolves({ MessageId: "m1" });
  sesMock.on(SendEmailCommand).resolves({ MessageId: "e1" });
  sfnMock.on(SendTaskSuccessCommand).resolves({});
});

const T0 = Date.UTC(2026, 11, 19, 23, 30);
const slowdown = (vehicleId: string, chainageM: number, s: number) => ({
  "detail-type": "SharpSlowdown",
  source: "kohra.core",
  detail: { vehicleId, ts: T0 + s * 1000, chainageM, dir: 1, fromKmh: 85, toKmh: 30 },
});

describe("fog-wall detector handler", () => {
  it("emits FogWallDetected on the third vehicle, then grows the same wall", async () => {
    const { handler } = await import("../src/fogwall/handler.js");
    expect((await handler(slowdown("v1", 120_000, 0) as any)).emitted).toBe(false);
    expect((await handler(slowdown("v2", 120_150, 10) as any)).emitted).toBe(false);
    const third = await handler(slowdown("v3", 120_380, 20) as any);
    expect(third.emitted).toBe(true);

    const ev = emitted()[0]!;
    expect(ev.source).toBe("kohra.ops");
    expect(ev.type).toBe("FogWallDetected");
    expect(ev.detail).toMatchObject({ dir: 1, chainageStartM: 120_000, chainageEndM: 120_380, vehicleCount: 3, suggestedKmh: 40 });

    const hardStop = {
      "detail-type": "HardStopConfirmed",
      source: "kohra.core",
      detail: { hazardId: "h1", vehicleId: "v4", ts: T0 + 30_000, lat: 27.9, lon: 77.7, chainageM: 120_420, dir: 1, speedBeforeKmh: 70 },
    };
    const fourth = await handler(hardStop as any);
    expect(fourth.wallId).toBe(third.wallId);
    const last = emitted().at(-1)!;
    expect(last.detail).toMatchObject({ wallId: third.wallId, vehicleCount: 4, suggestedKmh: 30, chainageEndM: 120_420 });
    expect([...rows.values()].filter((r) => r.type === "fog_wall")).toHaveLength(1);
  });

  it("ignores malformed events", async () => {
    const { handler } = await import("../src/fogwall/handler.js");
    const r = await handler({ "detail-type": "SharpSlowdown", detail: { vehicleId: "x" } } as any);
    expect(r.emitted).toBe(false);
    expect(emitted()).toHaveLength(0);
  });
});

const crash = {
  crashId: "crash-1",
  vehicleId: "v9",
  ts: T0,
  lat: 27.4,
  lon: 77.82,
  chainageM: 127_000,
  dir: 1,
  peakG: 6.2,
  emergencyEmail: "riya@example.com",
};

describe("crash flow lambdas", () => {
  it("ask-driver records the crash and asks A to send crash_check", async () => {
    const { handler } = await import("../src/crash/ask-driver.js");
    await handler({ taskToken: "tok", executionArn: "arn:exec", crash: crash as any });
    const row = rows.get("crash-1")!;
    expect(row.status).toBe("awaiting_driver");
    expect(row.taskToken).toBe("tok");
    expect(row.steps.map((s: any) => s.step)).toEqual(["crash_suspected", "crash_check_sent"]);
    expect(emitted()[0]).toEqual({
      source: "kohra.ops",
      type: "SendToVehicle",
      detail: { vehicleId: "v9", message: { type: "crash_check", vehicleId: "v9", crashId: "crash-1" } },
    });
  });

  it("driver-responded hands the token back to Step Functions", async () => {
    const ask = await import("../src/crash/ask-driver.js");
    await ask.handler({ taskToken: "tok", executionArn: "arn:exec", crash: crash as any });
    const { handler } = await import("../src/crash/driver-responded.js");
    const r = await handler({ detail: { crashId: "crash-1", vehicleId: "v9", ok: true } } as any);
    expect(r.result).toBe("driver ok");
    expect(sfnMock.commandCalls(SendTaskSuccessCommand)[0]!.args[0].input.taskToken).toBe("tok");
  });

  it("escalate notifies patrol and family, then emits CrashEscalated", async () => {
    const ask = await import("../src/crash/ask-driver.js");
    await ask.handler({ taskToken: "tok", executionArn: "arn:exec", crash: crash as any });
    const { handler } = await import("../src/crash/escalate.js");
    const out = await handler({ crash: crash as any, reason: "States.Timeout" });
    expect(out.notified).toEqual(["patrol", "family r***@example.com"]);
    expect(snsMock.commandCalls(PublishCommand)).toHaveLength(1);
    expect(sesMock.commandCalls(SendEmailCommand)[0]!.args[0].input.Destination?.ToAddresses).toEqual(["riya@example.com"]);
    const ev = emitted().at(-1)!;
    expect(ev.type).toBe("CrashEscalated");
    expect(ev.detail).toEqual({ crashId: "crash-1", vehicleId: "v9", lat: 27.4, lon: 77.82, notified: out.notified });
    const row = rows.get("crash-1")!;
    expect(row.status).toBe("escalated");
    expect(row.taskToken).toBeUndefined();
  });

  it("escalate still alerts patrol if the family email fails", async () => {
    sesMock.on(SendEmailCommand).rejects(new Error("Email address is not verified"));
    const { handler } = await import("../src/crash/escalate.js");
    const out = await handler({ crash: crash as any });
    expect(out.notified).toEqual(["patrol"]);
    expect(rows.get("crash-1")!.notifyFailures[0]).toMatch(/not verified/);
  });

  it("escalate fails loudly if nobody could be notified", async () => {
    snsMock.on(PublishCommand).rejects(new Error("boom"));
    sesMock.on(SendEmailCommand).rejects(new Error("boom"));
    const { handler } = await import("../src/crash/escalate.js");
    await expect(handler({ crash: crash as any })).rejects.toThrow(/EscalationFailed/);
    expect(emitted()).toHaveLength(0);
  });

  it("a late 'I'm OK' after escalation sends the patrol a follow-up", async () => {
    const ask = await import("../src/crash/ask-driver.js");
    await ask.handler({ taskToken: "tok", executionArn: "arn:exec", crash: crash as any });
    const esc = await import("../src/crash/escalate.js");
    await esc.handler({ crash: crash as any });
    snsMock.resetHistory();
    const { handler } = await import("../src/crash/driver-responded.js");
    const r = await handler({ detail: { crashId: "crash-1", vehicleId: "v9", ok: true } } as any);
    expect(r.result).toBe("late");
    expect(snsMock.commandCalls(PublishCommand)).toHaveLength(1);
    expect(rows.get("crash-1")!.status).toBe("escalated_driver_ok");
  });
});

vi.setConfig({ testTimeout: 10_000 });
