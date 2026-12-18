"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import { decrypt } from "@/utils/encryption";
import { MessageCircle, Loader2, User, SquarePen, Search, X } from "lucide-react";

const supabase = createClient();

type ConversationRow = {
  id: string;
  otherUserId: string | null;
  artistName: string;
  avatarUrl: string | null;
  lastMessage: string;
  lastMessageAt: string | null;
};

type SearchResult = {
  id: string;
  username: string | null;
  avatar_url: string | null;
};

function safeDecrypt(value: string) {
  try {
    return decrypt(value);
  } catch {
    return "Message";
  }
}

function formatTime(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

export default function InboxPage() {
  const params = useParams();
  const router = useRouter();
  const activeId = params?.conversationId as string | undefined;

  const [loading, setLoading] = useState(true);
  const [conversations, setConversations] = useState<ConversationRow[]>([]);

  // New message (start chat) states
  const [showNew, setShowNew] = useState(false);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [startError, setStartError] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    loadConversations();

    // Live updates: refresh the list whenever a new message arrives
    const channel = supabase
      .channel("inbox-list")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        () => loadConversations()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  async function loadConversations() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }

    const { data: myMemberships } = await supabase
      .from("conversation_members")
      .select("conversation_id")
      .eq("user_id", user.id);

    if (!myMemberships || myMemberships.length === 0) {
      setConversations([]);
      setLoading(false);
      return;
    }

    const conversationIds = myMemberships.map((m) => m.conversation_id);

    const { data: allMembers } = await supabase
      .from("conversation_members")
      .select("conversation_id, user_id")
      .in("conversation_id", conversationIds);

    const otherUserByConvo: Record<string, string> = {};
    (allMembers || []).forEach((m) => {
      if (m.user_id !== user.id) otherUserByConvo[m.conversation_id] = m.user_id;
    });

    const otherUserIds = Array.from(new Set(Object.values(otherUserByConvo)));

    const artistNameByUserId: Record<string, string> = {};
    const avatarByUserId: Record<string, string> = {};

    if (otherUserIds.length > 0) {
      // Try songs first for artist name
      const { data: songRows } = await supabase
        .from("songs")
        .select("user_id, artist_name")
        .in("user_id", otherUserIds);

      (songRows || []).forEach((s) => {
        if (s.user_id && !artistNameByUserId[s.user_id])
          artistNameByUserId[s.user_id] = s.artist_name;
      });

      // Fetch profiles for avatar + username/email fallback
      const { data: profileRows } = await supabase
        .from("profiles")
        .select("id, avatar_url, username, email")
        .in("id", otherUserIds);

      (profileRows || []).forEach((p) => {
        if (p.avatar_url) avatarByUserId[p.id] = p.avatar_url;
        // Fallback name if no song found
        if (!artistNameByUserId[p.id]) {
          artistNameByUserId[p.id] = p.username || p.email || "Unknown User";
        }
      });
    }

    // Latest message per conversation (one small query each, instead of loading every message)
    const lastMessageEntries = await Promise.all(
      conversationIds.map(async (id) => {
        const { data } = await supabase
          .from("messages")
          .select("conversation_id, message, created_at")
          .eq("conversation_id", id)
          .order("created_at", { ascending: false })
          .limit(1);
        return [id, data?.[0] || null] as const;
      })
    );

    const lastMessageByConvo: Record<string, { message: string; created_at: string } | null> = {};
    lastMessageEntries.forEach(([id, msg]) => {
      lastMessageByConvo[id] = msg as any;
    });

    let rows: ConversationRow[] = conversationIds.map((id) => {
      const otherUserId = otherUserByConvo[id] || null;
      const artistName = otherUserId
        ? artistNameByUserId[otherUserId] || "Unknown User"
        : "Unknown User";
      const last = lastMessageByConvo[id];

      return {
        id,
        otherUserId,
        artistName,
        avatarUrl: otherUserId ? avatarByUserId[otherUserId] || null : null,
        lastMessage: last?.message ? safeDecrypt(last.message) : "No messages yet",
        lastMessageAt: last?.created_at || null,
      };
    });

    rows.sort((a, b) => {
      if (!a.lastMessageAt && !b.lastMessageAt) return 0;
      if (!a.lastMessageAt) return 1;
      if (!b.lastMessageAt) return -1;
      return new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
    });

    // One thread per person: if older duplicate conversations exist with the same
    // person, keep only the most recent one in the list
    const seenUsers = new Set<string>();
    rows = rows.filter((r) => {
      if (!r.otherUserId) return true;
      if (seenUsers.has(r.otherUserId)) return false;
      seenUsers.add(r.otherUserId);
      return true;
    });

    setConversations(rows);
    setLoading(false);
  }

  // Search people to message
  function handleSearchChange(value: string) {
    setSearch(value);
    setStartError("");
    if (searchTimer.current) clearTimeout(searchTimer.current);

    const q = value.trim().replace(/[%_,]/g, "");
    if (q.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }

    setSearching(true);
    searchTimer.current = setTimeout(async () => {
      const { data: { user } } = await supabase.auth.getUser();
      let query = supabase
        .from("profiles")
        .select("id, username, avatar_url")
        .ilike("username", `%${q}%`)
        .limit(8);
      if (user) query = query.neq("id", user.id);

      const { data } = await query;
      setResults((data as SearchResult[]) || []);
      setSearching(false);
    }, 300);
  }

  // Start (or reopen) the one private chat with this person
  async function handleStartChat(otherId: string) {
    setStartingId(otherId);
    setStartError("");

    const { data, error } = await supabase.rpc("get_or_create_dm", { p_other: otherId });

    if (error || !data) {
      console.error("START CHAT ERROR:", error);
      setStartError("Could not start the chat. Please try again.");
      setStartingId(null);
      return;
    }

    setStartingId(null);
    setShowNew(false);
    setSearch("");
    setResults([]);
    router.push(`/inbox/${data}`);
  }

  function closeNew() {
    setShowNew(false);
    setSearch("");
    setResults([]);
    setStartError("");
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <Loader2 className="animate-spin text-orange-500" size={40} />
      </div>
    );
  }

  return (
    <div className="h-[calc(100vh-64px)] w-full bg-black text-white flex overflow-hidden min-h-0">
      <div className="w-full md:w-[340px] border-r border-zinc-800 flex flex-col h-full min-h-0 shrink-0">
        <div className="border-b border-white/5 px-6 py-5 shrink-0 flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Inbox</h1>
            <p className="text-zinc-400 text-xs font-normal mt-1">Private conversations</p>
          </div>
          <button
            onClick={() => (showNew ? closeNew() : setShowNew(true))}
            className="p-2 rounded-full bg-orange-500 hover:bg-orange-600 text-white transition-colors"
            title="New message"
          >
            {showNew ? <X size={16} /> : <SquarePen size={16} />}
          </button>
        </div>

        {/* New message search */}
        {showNew && (
          <div className="px-4 pt-4 shrink-0">
            <div className="flex items-center gap-2 bg-zinc-900 border border-white/10 rounded-xl px-3 py-2">
              <Search size={14} className="text-zinc-500 shrink-0" />
              <input
                autoFocus
                value={search}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="Search by username..."
                className="bg-transparent border-none text-xs flex-1 text-white placeholder-zinc-500 focus:outline-none"
              />
              {searching && <Loader2 size={14} className="animate-spin text-orange-500 shrink-0" />}
            </div>

            {startError && <p className="text-xs text-red-400 mt-2 px-1">{startError}</p>}

            {search.trim().length >= 2 && !searching && results.length === 0 && (
              <p className="text-xs text-zinc-500 mt-3 px-1">No users found.</p>
            )}

            <div className="mt-2 space-y-1">
              {results.map((r) => (
                <button
                  key={r.id}
                  onClick={() => handleStartChat(r.id)}
                  disabled={startingId !== null}
                  className="w-full flex items-center gap-3 rounded-xl px-2.5 py-2 hover:bg-zinc-800 transition text-left disabled:opacity-60"
                >
                  {r.avatar_url ? (
                    <img
                      src={r.avatar_url}
                      alt={r.username || "user"}
                      className="h-8 w-8 rounded-full object-cover shrink-0 border border-white/10"
                    />
                  ) : (
                    <div className="h-8 w-8 rounded-full bg-orange-500 flex items-center justify-center font-semibold text-black text-xs shrink-0">
                      {r.username?.charAt(0)?.toUpperCase() || <User size={13} />}
                    </div>
                  )}
                  <span className="text-xs font-semibold truncate flex-1">@{r.username || "user"}</span>
                  {startingId === r.id && <Loader2 size={14} className="animate-spin text-orange-500 shrink-0" />}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2">
          {conversations.length === 0 && (
            <div className="text-center mt-12 px-4">
              <MessageCircle className="mx-auto text-zinc-700 mb-4" size={48} />
              <h2 className="font-semibold text-sm">No Conversations</h2>
              <p className="text-zinc-400 text-xs font-normal mt-1">
                Tap the pencil button to message someone.
              </p>
            </div>
          )}

          {conversations.map((c) => {
            const isActive = c.id === activeId;
            return (
              <Link key={c.id} href={`/inbox/${c.id}`} className="block">
                <div className={`rounded-xl border p-3.5 transition ${
                  isActive ? "bg-zinc-900 border-orange-500/40" : "bg-zinc-900/60 border-white/5 hover:bg-zinc-800"
                }`}>
                  <div className="flex items-center gap-3">
                    {c.avatarUrl ? (
                      <img
                        src={c.avatarUrl}
                        className="h-9 w-9 rounded-full object-cover shrink-0 border border-white/10"
                        alt={c.artistName}
                      />
                    ) : (
                      <div className="h-9 w-9 rounded-full bg-orange-500 flex items-center justify-center font-semibold text-black text-xs shrink-0">
                        {c.artistName?.charAt(0)?.toUpperCase() || <User size={14} />}
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="font-semibold text-xs truncate">{c.artistName}</h2>
                        <span className="text-[10px] text-zinc-500 shrink-0">{formatTime(c.lastMessageAt)}</span>
                      </div>
                      <p className="text-zinc-400 text-xs font-normal truncate mt-0.5">{c.lastMessage}</p>
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </div>

      <div className="hidden md:flex flex-1 items-center justify-center bg-zinc-950">
        <div className="text-center">
          <h2 className="text-base font-semibold text-white">Select a conversation</h2>
          <p className="text-zinc-400 text-xs font-normal mt-2">Your messages will appear here.</p>
        </div>
      </div>
    </div>
  );
}
