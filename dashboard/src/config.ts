/** Build-time configuration (Vite env vars). See .env.example and scripts/write-env.sh. */
const env = import.meta.env;

const forceMock =
  env.VITE_MOCK === "1" || new URLSearchParams(window.location.search).get("mock") === "1";

export const config = {
  wsUrl: (env.VITE_WS_URL as string | undefined) || "",
  mock: forceMock || !env.VITE_WS_URL,
  userPoolId: (env.VITE_USER_POOL_ID as string | undefined) || "",
  userPoolClientId: (env.VITE_USER_POOL_CLIENT_ID as string | undefined) || "",
  mapApiKey: (env.VITE_MAP_API_KEY as string | undefined) || "",
  locationRegion: (env.VITE_LOCATION_REGION as string | undefined) || "ap-south-1",
  mapStyle: (env.VITE_MAP_STYLE as string | undefined) || "Monochrome",
  corridorUrl: (env.VITE_CORRIDOR_URL as string | undefined) || "/corridor.geojson",
  /** Part A's tollPlazas, in km. Defaults are approximate placeholders. */
  tollPlazasKm: ((env.VITE_TOLL_PLAZAS_KM as string | undefined) || "32,98,153")
    .split(",")
    .map(Number)
    .filter((n) => Number.isFinite(n)),
};

export const authEnabled = Boolean(config.userPoolId && config.userPoolClientId);
