// Public UI entry point. Everything here is public contract under constitution Principle V.
// Use named re-exports only: `export *` makes every page load every component (research R5).

export { toast } from "sonner";
export { useIsMobile } from "./hooks/use-mobile";
export { ThemeProvider, useTheme, type ThemeMode, type ThemeProviderProps } from "./theme/theme-provider";
export {
  defineBrand,
  type Brand,
  type BrandBackgrounds,
  type BrandConfig,
  type BrandEmail,
  type BrandFonts,
  type BrandLinks,
  type BrandLogos,
  type HexColor,
} from "./brand/define-brand";
export { BrandProvider, useBrand } from "./brand/brand-provider";
export { BrandLogo, type BrandLogoProps } from "./brand/brand-logo";

export { WidgetProvider, useWidgetFormat, type WidgetLabels, type WidgetProviderProps } from "./widgets/widget-provider";
export type { WidgetStateProps, WidgetStatus } from "./widgets/widget-state";
export { DataTable } from "./widgets/data-table/data-table";
export type {
  DataTableClientProps,
  DataTableColumn,
  DataTableFilter,
  DataTableProps,
  DataTableServerProps,
  DataTableState,
} from "./widgets/data-table/types";
export { KpiCard, type KpiCardProps, type KpiChange } from "./widgets/kpi-card/kpi-card";
export { ChartCard, type ChartCardProps, type ChartSeries } from "./widgets/chart-card/chart-card";
export { DateRangeFilter, type DateRangeFilterProps, type DateRangeValue } from "./widgets/date-range-filter/date-range-filter";

// --- generated:components:start ---
export { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "./components/accordion";
export { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogOverlay, AlertDialogPortal, AlertDialogTitle, AlertDialogTrigger } from "./components/alert-dialog";
export { Alert, AlertTitle, AlertDescription, AlertAction } from "./components/alert";
export { AspectRatio } from "./components/aspect-ratio";
export { Attachment, AttachmentGroup, AttachmentMedia, AttachmentContent, AttachmentTitle, AttachmentDescription, AttachmentActions, AttachmentAction, AttachmentTrigger } from "./components/attachment";
export { Avatar, AvatarImage, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarBadge } from "./components/avatar";
export { Badge, badgeVariants } from "./components/badge";
export { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator, BreadcrumbEllipsis } from "./components/breadcrumb";
export { BubbleGroup, Bubble, BubbleContent, BubbleReactions } from "./components/bubble";
export { ButtonGroup, ButtonGroupSeparator, ButtonGroupText, buttonGroupVariants } from "./components/button-group";
export { Button, buttonVariants } from "./components/button";
export { Calendar, CalendarDayButton } from "./components/calendar";
export { Card, CardHeader, CardFooter, CardTitle, CardAction, CardDescription, CardContent } from "./components/card";
export { type CarouselApi, Carousel, CarouselContent, CarouselItem, CarouselPrevious, CarouselNext, useCarousel } from "./components/carousel";
export { ChartContainer, ChartTooltip, ChartTooltipContent, ChartLegend, ChartLegendContent, ChartStyle, type ChartConfig } from "./components/chart";
export { Checkbox } from "./components/checkbox";
export { CodeBlock, CodeBlockHeader, CodeBlockTitle, CodeBlockActions, CodeBlockCopyButton, CodeBlockContent, CodeBlockLine, CodeBlockFooter } from "./components/code-block";
export { Collapsible, CollapsibleTrigger, CollapsibleContent } from "./components/collapsible";
export { Combobox, ComboboxInput, ComboboxContent, ComboboxList, ComboboxItem, ComboboxGroup, ComboboxLabel, ComboboxCollection, ComboboxEmpty, ComboboxSeparator, ComboboxChips, ComboboxChip, ComboboxChipsInput, ComboboxTrigger, ComboboxValue, useComboboxAnchor } from "./components/combobox";
export { Command, CommandDialog, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem, CommandShortcut, CommandSeparator } from "./components/command";
export { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuCheckboxItem, ContextMenuRadioItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuShortcut, ContextMenuGroup, ContextMenuPortal, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuRadioGroup } from "./components/context-menu";
export { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogOverlay, DialogPortal, DialogTitle, DialogTrigger } from "./components/dialog";
export { DirectionProvider, useDirection } from "./components/direction";
export { Drawer, DrawerPortal, DrawerOverlay, DrawerTrigger, DrawerClose, DrawerContent, DrawerHeader, DrawerFooter, DrawerTitle, DrawerDescription } from "./components/drawer";
export { DropdownMenu, DropdownMenuPortal, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "./components/dropdown-menu";
export { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent, EmptyMedia } from "./components/empty";
export { Field, FieldLabel, FieldDescription, FieldError, FieldGroup, FieldLegend, FieldSeparator, FieldSet, FieldContent, FieldTitle } from "./components/field";
export { HoverCard, HoverCardTrigger, HoverCardContent } from "./components/hover-card";
export { InputGroup, InputGroupAddon, InputGroupButton, InputGroupText, InputGroupInput, InputGroupTextarea } from "./components/input-group";
export { InputOTP, InputOTPGroup, InputOTPSlot, InputOTPSeparator } from "./components/input-otp";
export { Input } from "./components/input";
export { Item, ItemMedia, ItemContent, ItemActions, ItemGroup, ItemSeparator, ItemTitle, ItemDescription, ItemHeader, ItemFooter } from "./components/item";
export { Kbd, KbdGroup } from "./components/kbd";
export { Label } from "./components/label";
export { Marker, MarkerIcon, MarkerContent, markerVariants } from "./components/marker";
export { Menubar, MenubarPortal, MenubarMenu, MenubarTrigger, MenubarContent, MenubarGroup, MenubarSeparator, MenubarLabel, MenubarItem, MenubarShortcut, MenubarCheckboxItem, MenubarRadioGroup, MenubarRadioItem, MenubarSub, MenubarSubTrigger, MenubarSubContent } from "./components/menubar";
export { MessageScrollerProvider, MessageScroller, MessageScrollerViewport, MessageScrollerContent, MessageScrollerItem, MessageScrollerButton, useMessageScroller, useMessageScrollerScrollable, useMessageScrollerVisibility } from "./components/message-scroller";
export { MessageGroup, Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "./components/message";
export { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "./components/native-select";
export { NavigationMenu, NavigationMenuList, NavigationMenuItem, NavigationMenuContent, NavigationMenuTrigger, NavigationMenuLink, NavigationMenuIndicator, NavigationMenuViewport, navigationMenuTriggerStyle } from "./components/navigation-menu";
export { Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "./components/pagination";
export { Popover, PopoverAnchor, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "./components/popover";
export { Progress } from "./components/progress";
export { Questionnaire, QuestionnaireActions, QuestionnaireChoice, QuestionnaireChoiceDescription, QuestionnaireChoices, QuestionnaireDescription, QuestionnaireError, QuestionnaireInput, QuestionnaireItem, QuestionnaireNext, QuestionnairePrevious, QuestionnaireProgress, QuestionnaireSkip, QuestionnaireSubmit, QuestionnaireTitle } from "./components/questionnaire";
export { RadioGroup, RadioGroupItem } from "./components/radio-group";
export { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./components/resizable";
export { ScrollArea, ScrollBar } from "./components/scroll-area";
export { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectScrollDownButton, SelectScrollUpButton, SelectSeparator, SelectTrigger, SelectValue } from "./components/select";
export { Separator } from "./components/separator";
export { Sheet, SheetTrigger, SheetClose, SheetContent, SheetHeader, SheetFooter, SheetTitle, SheetDescription } from "./components/sheet";
export { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInput, SidebarInset, SidebarMenu, SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarRail, SidebarSeparator, SidebarTrigger, useSidebar } from "./components/sidebar";
export { Skeleton } from "./components/skeleton";
export { Slider } from "./components/slider";
export { Toaster } from "./components/sonner";
export { Spinner } from "./components/spinner";
export { Switch } from "./components/switch";
export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption } from "./components/table";
export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants } from "./components/tabs";
export { Textarea } from "./components/textarea";
export { ToggleGroup, ToggleGroupItem } from "./components/toggle-group";
export { Toggle, toggleVariants } from "./components/toggle";
export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./components/tooltip";
export { Trace, TraceLine, TraceIcon, TraceTitle, TraceDescription, TraceCollapsible, TraceCollapsibleTrigger, TraceCollapsibleContent } from "./components/trace";
// --- generated:components:end ---
