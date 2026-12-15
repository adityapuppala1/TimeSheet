/** D5: advisory banner above the Onboarding tabs. Never a reservation; conversion checks the seat. */
import { useQuery } from "@tanstack/react-query";
import { hrSeatHeadroomKey, hrPreJoinersApi } from "../../services/hr-api";
import { seatBannerText } from "../../lib/hr-pre-joiners";
import { Alert, AlertDescription } from "../ui/alert";

export function HrSeatHeadroomBanner() {
  const q = useQuery({ queryKey: hrSeatHeadroomKey, queryFn: hrPreJoinersApi.seats, retry: false });
  const text = q.data ? seatBannerText(q.data) : null;
  if (!text) return null;
  return (
    <Alert role="status">
      <AlertDescription className="break-words">{text}</AlertDescription>
    </Alert>
  );
}
