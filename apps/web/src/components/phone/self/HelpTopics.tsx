/** Ask HR's topics as tiles: the workspace's own categories. One opens a new request with that category chosen. */
import { useQuery } from "@tanstack/react-query";
import { MessageCircle } from "lucide-react";
import { HR_HELP_KEY, hrHelpApi } from "../../../services/hr-help-api";
import { PhoneSection } from "../kit";
import "./self.css";

export function HelpTopics({ onPick }: Readonly<{ onPick: (categoryId: string) => void }>) {
  const options = useQuery({ queryKey: [...HR_HELP_KEY, "options"], queryFn: hrHelpApi.options, retry: false });
  const topics = options.data?.categories ?? [];
  if (topics.length === 0) return null;
  return (
    <PhoneSection title="Topics" className="!mt-0">
      <div className="self-tiles">
        {topics.map((t) => (
          <button key={t.id} type="button" className="focus-ring" aria-haspopup="dialog" onClick={() => onPick(t.id)}>
            <span className="phone-tile" data-tone="main" data-area="chat"><MessageCircle aria-hidden="true" /></span>
            {t.name}
          </button>
        ))}
      </div>
    </PhoneSection>
  );
}
