/** WHAT: the members of a group, searched on the server and shown a page at a time. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { BuddyChatView } from "@timesheet/shared";
import { buddyChatApi } from "../../../services/buddy-chat-api";

export const membersKey = (chatId: number) => ["buddy", "members", chatId];

export function useMembers(view: BuddyChatView, enabled = true) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const wait = setTimeout(() => {
      setQ(text.trim());
      setPage(1);
    }, text ? 250 : 0);
    return () => clearTimeout(wait);
  }, [text]);
  const answer = useQuery({
    queryKey: [...membersKey(view.id), q, page, view.memberCount, view.changeSeq],
    queryFn: () => buddyChatApi.members(view.id, q, page),
    placeholderData: (before) => before,
    enabled,
    gcTime: 0
  });
  return { text, setText, page, setPage, answer };
}
