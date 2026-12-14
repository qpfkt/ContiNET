export type Country = {
  name: string;
  direct: boolean;
  flag: string;
  auto: boolean;
  country: string;
  host: string;
  port: number | string;
  exit: string;
  limit: number;
  nord: string;
};
export type Link = {
  id: string;
  name: string;
  url: string;
  auto: boolean;
  nodes: string[];
  devices: number;
  quota_gb: number;
  reset_day: number;
  usage: { used: number; start: string; reset: string };
};
export type Panel = {
  server: {
    name: string;
    flag: string;
    ip: string;
    domain: string;
    sni: string;
    vless_port: number;
    hy2: boolean;
    hy2_port: number;
    sub_port: number;
    running: boolean;
    version: string;
    continet: string;
    first_password: boolean;
  };
  nodes: Country[];
  subs: Link[];
  nord: {
    active: boolean;
    credentials: boolean;
    places: { id: string; flag: string; label: string; node: string }[];
  };
};
export type Live = {
  ok: boolean;
  error?: string;
  nodes: Record<
    string,
    {
      open: number;
      idle: number;
      peak: number;
      freed: number;
      full_ago: number | null;
    }
  >;
  subs: Record<
    string,
    {
      used: number;
      devices: [string, number, number][];
      refused: [string, number][];
    }
  >;
};
export type Save = (
  path: string,
  data?: object,
  method?: "POST" | "DELETE",
) => Promise<boolean>;
