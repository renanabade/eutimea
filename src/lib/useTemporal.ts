import { useAuth } from "@/lib/auth";
import { deviceTemporalPreferences } from "@/lib/region";
import type { TemporalPreferences } from "@/lib/temporal";

/** Account region, date and clock. The device only counts while the account has no region yet. */
export function useAccountTemporal(): TemporalPreferences {
  const user = useAuth().data;
  const device = deviceTemporalPreferences();
  if (!user) return device;
  return {
    region: user.region ?? device.region,
    hour_cycle: user.hour_cycle || "auto",
    date_format: user.date_format || "auto",
  };
}
