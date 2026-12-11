import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'ViralLens — Chat With Your Documents',
  description:
    'Private, source-grounded document Q&A with citations, versioning, and table-aware PDF retrieval.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
