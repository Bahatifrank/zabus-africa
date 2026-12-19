"use client";

import { useState } from "react";
import { createClient } from "@/utils/supabase/client";
import Link from "next/link";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorStatus, setErrorStatus] = useState(false); // New state for error UI
  const supabase = createClient();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorStatus(false); // Reset error state on new attempt
    
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      setLoading(false);
      setErrorStatus(true); // Trigger the red button
      
      // Reset the button back to orange after 3 seconds
      setTimeout(() => {
        setErrorStatus(false);
      }, 3000);
      return;
    }

    if (data.session) {
      if (email === "your-admin-email@gmail.com") {
        window.location.href = "/admin/dashboard";
      } else {
        window.location.href = "/playlists";
      }
    }
  };

  return (
    <div className="flex items-center justify-center min-h-[calc(100dvh-14rem)] lg:min-h-[calc(100dvh-11rem)] py-2">
      <div className="w-full max-w-md bg-zinc-900 p-6 sm:p-10 rounded-3xl sm:rounded-[2.5rem] border border-zinc-800 shadow-2xl">
        <div className="text-center mb-6 sm:mb-10">
          <h1 className="text-xl font-bold text-orange-500 tracking-tight">
            Zabus<span className="text-white">.Africa</span>
          </h1>
          <p className="text-zinc-400 text-xs mt-2 font-normal">
            Welcome back to the sound
          </p>
        </div>
        
        <form onSubmit={handleLogin} className="space-y-5">
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-2 ml-1">
              Email Address
            </label>
            <input 
              type="email" 
              className={`w-full bg-black border p-4 rounded-2xl text-white text-xs outline-none transition font-normal ${
                errorStatus ? 'border-red-500' : 'border-zinc-800 focus:border-orange-500 focus:ring-1 focus:ring-orange-500'
              }`}
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-2 ml-1">
              Password
            </label>
            <input 
              type="password" 
              className={`w-full bg-black border p-4 rounded-2xl text-white text-xs outline-none transition font-normal ${
                errorStatus ? 'border-red-500' : 'border-zinc-800 focus:border-orange-500 focus:ring-1 focus:ring-orange-500'
              }`}
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <button 
            disabled={loading}
            className={`w-full font-semibold py-4 rounded-2xl transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed shadow-lg text-xs tracking-wide ${
              errorStatus 
                ? "bg-red-600 text-white animate-shake shadow-red-500/20" 
                : "bg-orange-500 hover:bg-orange-400 text-black shadow-orange-500/20"
            }`}
          >
            {loading ? "Authenticating..." : errorStatus ? "Wrong Credentials" : "Sign In"}
          </button>
        </form>

        <div className="mt-10 text-center border-t border-white/5 pt-8">
          <p className="text-zinc-400 text-xs font-normal">
            New to Zabus?{" "}
            <Link 
              href="/signup" 
              className="text-white hover:text-orange-500 font-medium underline underline-offset-4 transition-colors ml-1"
            >
              Create an Account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}