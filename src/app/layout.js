import "./globals.css";

// Shared page metadata; individual routes can override these defaults.
export const metadata = {
  title: "Paras Production Desk",
  description: "Drive PDF extraction, ERP mapping and audited production entry",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
