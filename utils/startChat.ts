import { createClient } from "@/utils/supabase/client";

export async function startChat(otherUserId: string) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("get_or_create_dm", { p_other: otherUserId });
  if (error) throw error;
  return data as string; // conversation id
}