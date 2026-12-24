import { Greeting } from "./components/Greeting";

// Skeleton page (Tasks 1-2). The chat arrives in Task 10.
export default function Home() {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-2 p-6">
      <h1 className="text-xl font-semibold">Electronics Assistant</h1>
      <Greeting />
    </main>
  );
}
