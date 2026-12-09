import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/** Once per request, also when generateMetadata and the page both ask. */
export const getSession = cache(async () => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;

  // Application code uses the persisted timestamp, not Better Auth's boolean.
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      number: true,
      role: true,
      name: true,
      email: true,
      emailVerifiedAt: true,
      image: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (!user) return null;
  return { ...session, user };
});
export async function requireSession() {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}

export async function requireAdmin() {
  // getSession reads the current role from Prisma on every request.
  const session = await requireSession();
  if (session.user.role !== "ADMIN") redirect("/");
  return session;
}
