'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { getMe } from '@/lib/api';

export default function HomePage() {
  const router = useRouter();

  useEffect(() => {
    getMe().then((user) => {
      router.replace(user ? '/app' : '/login');
    });
  }, [router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      Loading workspace...
    </div>
  );
}
