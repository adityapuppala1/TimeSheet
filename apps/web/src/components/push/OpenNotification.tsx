/** WHAT: /app/open/:id, where a push leads. It asks the server which page the notification is about, so that the push itself never says it. */
import { useEffect } from "react";
import { useNavigate, useParams } from "react-router";
import { runInBackground } from "../../lib/run-in-background";
import { pushApi } from "../../services/push-api";
import { safeReturnTo } from "../../utils/return-to";
import { AppLoader } from "../ui/app-loader";

const INBOX = "/app/inbox";

export function OpenNotification() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  useEffect(() => {
    let left = false;
    const go = (link: string | null) => {
      // A link of the app only. An older notification can hold a full address.
      if (!left) void navigate(link?.startsWith("/app") ? safeReturnTo(link) : INBOX, { replace: true });
    };
    // Gone, somebody else's, or not reached: the inbox shows what there is.
    runInBackground(pushApi.openNotification(id).then((answer) => go(answer.link), () => go(null)));
    return () => {
      left = true;
    };
  }, [id, navigate]);
  return <AppLoader label="Opening…" />;
}
