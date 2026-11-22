"use client";

import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
  Kbd,
  KbdGroup,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@avrik-ai/core-platform/ui";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";

import type { ExampleMap } from "../types";

const chartData = [
  { month: "Jan", queries: 186 },
  { month: "Feb", queries: 305 },
  { month: "Mar", queries: 237 },
];
const chartConfig = { queries: { label: "Queries", color: "var(--chart-2)" } } satisfies ChartConfig;
const roles = [
  { name: "Owner", members: 2 },
  { name: "Editor", members: 14 },
];

export const dataDisplayExamples: ExampleMap = {
  "avatar/Default": () => (
    <Avatar>
      <AvatarFallback>AK</AvatarFallback>
    </Avatar>
  ),
  "avatar/Group": () => (
    <AvatarGroup>
      <Avatar>
        <AvatarFallback>AK</AvatarFallback>
      </Avatar>
      <Avatar>
        <AvatarFallback>JP</AvatarFallback>
        <AvatarBadge />
      </Avatar>
      <AvatarGroupCount>+3</AvatarGroupCount>
    </AvatarGroup>
  ),
  "table/Default": () => (
    <Table className="max-w-md">
      <TableCaption>Roles in this org</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Role</TableHead>
          <TableHead className="text-right">Members</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {roles.map((role) => (
          <TableRow key={role.name}>
            <TableCell>{role.name}</TableCell>
            <TableCell className="text-right tabular-nums">{role.members}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ),
  "chart/Default": () => (
    <ChartContainer config={chartConfig} className="h-48 max-w-md">
      <BarChart accessibilityLayer data={chartData}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="month" tickLine={false} axisLine={false} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="queries" fill="var(--color-queries)" radius={4} />
      </BarChart>
    </ChartContainer>
  ),
  "code-block/Default": () => (
    <CodeBlock className="max-w-md">
      <CodeBlockHeader>
        <CodeBlockTitle>install.sh</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value="pnpm add @avrik-ai/core-platform" />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent>
        <CodeBlockLine>pnpm add @avrik-ai/core-platform</CodeBlockLine>
      </CodeBlockContent>
    </CodeBlock>
  ),
  "code-block/Destructive": () => (
    <CodeBlock variant="destructive" className="max-w-md">
      <CodeBlockContent>
        <CodeBlockLine>Error: connection refused</CodeBlockLine>
      </CodeBlockContent>
    </CodeBlock>
  ),
  "kbd/Default": () => (
    <KbdGroup>
      <Kbd>⌘</Kbd>
      <Kbd>J</Kbd>
    </KbdGroup>
  ),
};
