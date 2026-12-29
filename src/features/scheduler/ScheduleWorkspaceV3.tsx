"use client";

import { signature } from "@/features/attendance/live";
import { useRef,useEffect, useMemo, useState, type DragEvent } from "react";

import { ManagementModal } from "@/components/ManagementModal";
import { DAILY_TIME_SLOTS } from "./constants";
import { getVisibleStaffIndexes } from "./callOutVisibility";
import {
  createDemoGrid,
  DEMO_STAFF,
  type DemoGridCell,
} from "./demoData";
import {
  ScheduleGridEnhanced,
  type ScheduleGridMutation,
} from "./ScheduleGridEnhanced";
import styles from "./ScheduleWorkspaceV3.module.css";
import type { AssignmentType, StaffColumn } from "./types";
import { useSchedulerConfirm } from "./useSchedulerConfirm";

type LocationOption = {
  id: string;
  name: string;
  code: string;
};

type ScheduleStaff = StaffColumn & {
  role: string;
  teamId: string | null;
  availableSlots: string[];
  onHold?: boolean;
};

type PopulatedClient = {
  _id?: string;
  id?: string;
  displayCode?: string;
  fullName?: string;
  color?: string;
};

type ScheduleAssignment = {
  id: string;
  staffId: string;
  clientId: string | PopulatedClient | null;
  startTime: string;
  endTime: string;
  assignmentType: AssignmentType;
  source: "AUTO" | "MANUAL" | "TEMPLATE" | "COPIED";
  locked: boolean;
  manuallyOverridden: boolean;
};

type UnplacedRecord = {
  id: string;
  clientId: string | null;
  clientCode: string | null;
  clientColor: string | null;
  displayText: string;
  originalStaffId: string | null;
  originalStartTime: string;
  reason: string;
  origin?: "MANUAL_DISPLACEMENT" | "AUTO_UNCOVERED";
};

type ScheduleResponse = {
  connected?:boolean;importedHours?:string[];
  review?: import("./server/syncProfiles").Review[];
  calendarWarnings?:string[];
  locationId?: string;
  date?: string;
  staff?: ScheduleStaff[];
  rosterStaff?: Array<{ id: string; name: string }>;
  clients?: Array<{ id: string; code: string; name: string }>;
  assignments?: ScheduleAssignment[];
  clientEvents?: Array<{clientId:string;clientCode:string;startTime:string;eventType:string}>;
  recentSavedScheduleDates?: string[];
  requiredClientSlots?: number;
  error?: string;
};

type LocationsResponse = {
  locations?: LocationOption[];
  error?: string;
};

type UnplacedResponse = {
  unplacedAssignments?: UnplacedRecord[];
  unplacedAssignment?: UnplacedRecord;
  success?: boolean;
  error?: string;
};

type ClientCallOutResponse = { success?: boolean; selectedClientIds?: string[]; addedCount?: number; removedCount?: number; error?: string };

type CallOutResponse = {
  success?: boolean;
  selectedStaffIds?: string[];
  fullDayStaffIds?: string[];
  addedCount?: number;
  removedCount?: number;
  error?: string;
};

type GenerateMetrics = {
  requiredClientSlots?: number;
  coveredClientSlots?: number;
  uncoveredClientSlots?: number;
};

type GenerateResponse = {
  calendarWarnings?:string[];
  success?: boolean;
  regenerationSummary?: { changed: number; unchanged: number; added: number; removed: number; protected: number };
  metrics?: GenerateMetrics;
  warnings?: unknown[];
  uncoveredRequirements?: unknown[];
  affectedStaffIds?: string[];
  priorityUnplacedCount?: number;
  resolvedUnplacedCount?: number;
  unplacedRemainingCount?: number;
  addedAssignmentCount?: number;
  removedAssignmentCount?: number;
  reservedBreakCount?: number;
  breakReliefSwapCount?: number;
  unplacedBreakStaffIds?: string[];
  automaticOverrideMode?: boolean;
  error?: string;
};

type GenerateRangeResponse = {
  success?: boolean;
  results?: Array<{
    date: string;
    skipped: boolean;
    metrics?: GenerateMetrics;
    warningCount?: number;
    unplacedBreakStaffIds?:string[];
  }>;
  error?: string;
};

type BatchResponse = {
  success?: boolean;
  updatedCount?: number;
  forced?: boolean;
  requiresConfirmation?: boolean;
  conflicts?: Array<{
    code: string;
    message: string;
  }>;
  error?: string;
};

type CopyDayResponse = {
  success?: boolean;
  copiedCount?: number;
  warnings?: string[];
  error?: string;
};



const ALL_DEMO_SLOTS = DAILY_TIME_SLOTS.map((slot) => slot.startTime);

function createDemoStaff(): ScheduleStaff[] {
  return DEMO_STAFF.map((staffMember) => ({
    ...staffMember,
    role: "BT",
    teamId: null,
    availableSlots: [...ALL_DEMO_SLOTS],
  }));
}

function getTodayForDateInput(): string {
  const now = new Date();
  const localTime = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return localTime.toISOString().slice(0, 10);
}

function addDays(dateText: string, numberOfDays: number): string {
  const date = new Date(`${dateText}T12:00:00`);
  date.setDate(date.getDate() + numberOfDays);
  return date.toISOString().slice(0, 10);
}

function getMonday(dateText: string): string {
  const date = new Date(`${dateText}T12:00:00`);
  const day = date.getDay();
  const offset = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + offset);
  return date.toISOString().slice(0, 10);
}

async function readJson<T>(response: Response): Promise<T> {
  const data = (await response.json()) as T;
  if (response.status === 401) {
    window.location.href = "/login";
    throw new Error("Your session expired. Please sign in again.");
  }
  return data;
}

function createEmptyCell(): DemoGridCell {
  return { text: "", assignmentType: "EMPTY" };
}

function createUnavailableCell(): DemoGridCell {
  return {
    text: "",
    assignmentType: "UNAVAILABLE",
    color: "#8D8D8D",
    locked: true,
  };
}

function clientFromAssignment(assignment: ScheduleAssignment): PopulatedClient | null {
  return assignment.clientId && typeof assignment.clientId === "object"
    ? assignment.clientId
    : null;
}

function clientIdFromAssignment(assignment: ScheduleAssignment): string | null {
  if (!assignment.clientId) return null;
  if (typeof assignment.clientId === "string") return assignment.clientId;
  return String(assignment.clientId._id ?? assignment.clientId.id ?? "") || null;
}

function assignmentToGridCell(assignment: ScheduleAssignment): DemoGridCell {
  const client = clientFromAssignment(assignment);
  const clientId = clientIdFromAssignment(assignment);
  const clientCode = client?.displayCode ?? null;
  const common = {
    clientId,
    clientCode,
    source: assignment.source,
    locked: assignment.locked || assignment.manuallyOverridden,
  };

  switch (assignment.assignmentType) {
    case "CLIENT_1_TO_1":
      return {
        ...common,
        text: clientCode ? `${clientCode} 1:1` : "Client 1:1",
        assignmentType: "CLIENT_1_TO_1",
        color: client?.color || "#D9F4EE",
      };
    case "BREAK":
      return { ...common, clientId: null, clientCode: null, text: "Break", assignmentType: "BREAK", color: "#FFFFFF" };
    case "BREAK_NAP":
      return { ...common, text: clientCode ? `Break/Nap · ${clientCode}` : "Break/Nap", assignmentType: "BREAK_NAP", color: "#FFF3D6" };
    case "BREAK_SPEECH":
      return { ...common, text: clientCode ? `Break/Speech · ${clientCode}` : "Break/Speech", assignmentType: "BREAK_SPEECH", color: "#E4F1FA" };
    case "NAP":
      return { ...common, text: clientCode ? `${clientCode} Nap` : "Nap", assignmentType: "NAP", color: "#F4EFE3" };
    case "SPEECH":
      return { ...common, text: clientCode ? `${clientCode} Speech` : "Speech", assignmentType: "SPEECH", color: "#DCE9F8" };
    case "UNAVAILABLE":
      return createUnavailableCell();
    case "OPEN":
      return {
        ...common,
        clientId: null,
        clientCode: null,
        text: "",
        assignmentType: "OPEN",
      };
    default:
      return createEmptyCell();
  }
}

function buildGrid(staff: ScheduleStaff[], assignments: ScheduleAssignment[]): DemoGridCell[][] {
  const staffIndexById = new Map(staff.map((staffMember, index) => [staffMember.id, index]));
  const timeIndexByStartTime = new Map(DAILY_TIME_SLOTS.map((slot, index) => [slot.startTime, index]));

  const grid = DAILY_TIME_SLOTS.map((timeSlot) =>
    staff.map((staffMember) =>
      staffMember.availableSlots.includes(timeSlot.startTime)
        ? createEmptyCell()
        : createUnavailableCell()
    )
  );

  assignments.forEach((assignment) => {
    const row = timeIndexByStartTime.get(assignment.startTime);
    const column = staffIndexById.get(String(assignment.staffId));
    if (row === undefined || column === undefined) return;
    grid[row][column] = assignmentToGridCell(assignment);
  });

  return grid;
}

function countDemoClientBlocks(grid: DemoGridCell[][]): number {
  return grid.reduce(
    (total, row) => total + row.filter((cell) => cell.assignmentType === "CLIENT_1_TO_1").length,
    0
  );
}

function formatMetrics(metrics: GenerateMetrics | undefined): string {
  if (!metrics) return "Schedule operation completed.";
  const required = metrics.requiredClientSlots ?? 0;
  const covered = metrics.coveredClientSlots ?? 0;
  const uncovered = metrics.uncoveredClientSlots ?? Math.max(required - covered, 0);
  return `${covered}/${required} required client blocks covered; ${uncovered} uncovered.`;
}

function clientWasMovedInsideBatch(clientId: string, mutations: ScheduleGridMutation[]): boolean {
  return mutations.some(
    (mutation) =>
      mutation.nextCell.assignmentType === "CLIENT_1_TO_1" &&
      mutation.nextCell.clientId === clientId
  );
}

function unplacedLabel(record: UnplacedRecord): string {
  return record.clientCode || record.displayText.replace(/\s+1:1$/i, "").split(/\s+/)[0] || "Client";
}

function unplacedReasonLabel(record: UnplacedRecord): string {
  const reason = record.reason ?? "";

  if (reason.includes("No staff member is scheduled or available")) {
    return "No staff available at this time";
  }

  if (reason.includes("already have an assignment")) {
    return "All available staff are occupied";
  }

  if (reason.includes("staff member(s) are free")) {
    return "Free staff blocked by scheduling rules";
  }

  return "Needs scheduling";
}

export function ScheduleWorkspaceV3({refreshKey=0,onGenerate}:{refreshKey?:number;onGenerate?:()=>void}) {
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const latest=useRef(0);
  const [sync,setSync]=useState<{time:string,connected:boolean,importedHours?:string[],review:ScheduleResponse["review"]}>({time:"",connected:true,review:[]});
  async function updateAvailability(change:object){
    setWorking(true);
    try{
      const res=await fetch("/api/availability",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({locationId,date:selectedDate,...change})});
      if(!res.ok)throw Error();
      await loadSchedule();
    }catch{setStatusMessage("Availability update failed. Refresh and try again.");}
    finally{setWorking(false);}
  }
  const [locationId, setLocationId] = useState("");
  const [selectedDate, setSelectedDate] = useState(getTodayForDateInput);
  const [staff, setStaff] = useState<ScheduleStaff[]>([]);
  const [events,setEvents]=useState<NonNullable<ScheduleResponse["clientEvents"]>>([]);
  const [initialGrid, setInitialGrid] = useState<DemoGridCell[][]>([]);
  const [requiredClientSlots, setRequiredClientSlots] = useState(0);
  const [gridVersion, setGridVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [statusMessage, setStatusMessage] = useState("Loading the clinic schedule...");
  const [schedulerWarnings, setSchedulerWarnings] = useState<string[]>([]);
  const [showSchedulerWarnings, setShowSchedulerWarnings] = useState(false);
  const [unplacedAssignments, setUnplacedAssignments] = useState<UnplacedRecord[]>([]);
  const [placementRecord, setPlacementRecord] = useState<UnplacedRecord | null>(null);
  const [detailsRecord, setDetailsRecord] = useState<UnplacedRecord | null>(null);
  const [showCallOutPanel, setShowCallOutPanel] = useState(false);
  const [rosterStaff, setRosterStaff] = useState<Array<{ id: string; name: string }>>([]);
  const [attendance, setAttendance] = useState<Array<{ personType: "staff" | "client"; personId: string; mode: "IN" | "OUT"; startTime: string; endTime: string }>>([]);
  const [savedAttendance, setSavedAttendance] = useState<typeof attendance>([]);
  const [callOutTab, setCallOutTab] = useState<"staff" | "clients">("staff");
  const [clients, setClients] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [callOutClientIds, setCallOutClientIds] = useState<string[]>([]);
  const [savedCallOutClientIds, setSavedCallOutClientIds] = useState<string[]>([]);
  const [callOutStaffIds, setCallOutStaffIds] = useState<string[]>([]);
  const [savedCallOutStaffIds, setSavedCallOutStaffIds] = useState<string[]>([]);
  const [fullDayCallOutStaffIds, setFullDayCallOutStaffIds] = useState<string[]>([]);
  const [showCopyPanel, setShowCopyPanel] = useState(false);
  const [copySourceDate, setCopySourceDate] = useState(() => addDays(getTodayForDateInput(), -1));
  const confirmation = useSchedulerConfirm();

  const demoMode = locationId.startsWith("demo-");
  const locationName = useMemo(
    () => locations.find((location) => location.id === locationId)?.name ?? "Clinic",
    [locations, locationId]
  );

  const visibleStaffIndexes = useMemo(
    () =>
      getVisibleStaffIndexes(
        staff.map((staffMember) => staffMember.id),
        fullDayCallOutStaffIds
      ),
    [staff, fullDayCallOutStaffIds]
  );
  const visibleStaff = useMemo(
    () => visibleStaffIndexes.map((index) => staff[index]).filter(Boolean),
    [staff, visibleStaffIndexes]
  );
  const visibleGrid = useMemo(
    () =>
      initialGrid.map((row) =>
        visibleStaffIndexes.map((index) => row[index] ?? createEmptyCell())
      ),
    [initialGrid, visibleStaffIndexes]
  );
  const hiddenCallOutStaffNames = useMemo(() => {
    const hidden = new Set(fullDayCallOutStaffIds);
    return staff
      .filter((staffMember) => hidden.has(staffMember.id))
      .map((staffMember) => staffMember.name);
  }, [staff, fullDayCallOutStaffIds]);

  const placementCell = useMemo<DemoGridCell | null>(() => {
    if (!placementRecord) return null;
    const clientCode = unplacedLabel(placementRecord);
    return {
      text: placementRecord.displayText || `${clientCode} 1:1`,
      assignmentType: "CLIENT_1_TO_1",
      color: placementRecord.clientColor || "#D9F4EE",
      clientId: placementRecord.clientId,
      clientCode,
      source: "MANUAL",
      locked: true,
    };
  }, [placementRecord]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedDate = params.get("date");
    if (requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
      setSelectedDate(requestedDate);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const requestedLocationId = new URLSearchParams(window.location.search).get("locationId");
    async function loadLocations() {
      try {
        const response = await fetch("/api/locations", { cache: "no-store" });
        const data = await readJson<LocationsResponse>(response);
        if (!response.ok) throw new Error(data.error || "Locations could not be loaded.");
        if (cancelled) return;
        const nextLocations = data.locations ?? [];
        if (nextLocations.length === 0) throw new Error("No clinic locations are currently stored.");
        setLocations(nextLocations);
        setLocationId(nextLocations.find((location) => location.id === requestedLocationId)?.id ?? nextLocations[0].id);
      } catch {
        if (cancelled) return;
        setLocations([]);setLocationId("");setLoading(false);
        setStatusMessage("Clinics could not be loaded. Reload the page to reconnect.");
      }
    }
    void loadLocations();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setPlacementRecord(null);
    setDetailsRecord(null);
    setShowCallOutPanel(false);
    setCallOutStaffIds([]);
    setSavedCallOutStaffIds([]);
    setFullDayCallOutStaffIds([]);
    latest.current++;
    setSync({connected:true,time:"",review:[]});
    setSavedAttendance([]);setAttendance([]);setClients([]);setRosterStaff([]);setStaff([]);setInitialGrid([]);setEvents([]);setUnplacedAssignments([]);setSchedulerWarnings([]);
    if (!locationId || !selectedDate) {setLoading(false);return;}
    void loadSchedule(locationId, selectedDate);
  }, [locationId, selectedDate,refreshKey]);

  const [liveStatus,setLiveStatus]=useState("Checking attendance");
  useEffect(()=>{
    if(!locationId||!selectedDate||demoMode||loading||working||showCallOutPanel)return;
    let stopped=false, pending=false;
    async function check(){
      if(document.hidden||pending)return;
      pending=true;
      try{
        const res=await fetch("/api/attendance-overrides?"+new URLSearchParams({locationId,date:selectedDate}),{cache:"no-store"});
        if(!res.ok)throw Error();
        const {overrides}=await res.json();
        if(stopped)return;
        if(signature(overrides)!==signature(savedAttendance)){
          if(document.querySelector("dialog[open], [role=dialog], input:focus, select:focus, textarea:focus")){
            setLiveStatus("Attendance changed · finish editing to refresh");
            return;
          }
          await loadSchedule(locationId,selectedDate);
        }
        if(!stopped)setLiveStatus("Local overrides checked");
      }catch{if(!stopped)setLiveStatus("Sync interrupted · retrying");}
      finally{pending=false;}
    }
    const timer=setInterval(check,20000);
    window.addEventListener("focus",check);
    return ()=>{stopped=true;clearInterval(timer);window.removeEventListener("focus",check);};
  },[locationId,selectedDate,savedAttendance,loading,working,showCallOutPanel,demoMode]);

  function loadDemoSchedule() {
    const nextGrid = createDemoGrid();
    setStaff(createDemoStaff());
    setInitialGrid(nextGrid);
    setRequiredClientSlots(countDemoClientBlocks(nextGrid));
    setUnplacedAssignments([]);
    setCallOutStaffIds([]);
    setSavedCallOutStaffIds([]);
    setFullDayCallOutStaffIds([]);
    setGridVersion((current) => current + 1);
    setLoading(false);
  }

  async function loadUnplacedAssignments(requestedLocationId = locationId, requestedDate = selectedDate) {
    const generation=latest.current;
    if (!requestedLocationId || requestedLocationId.startsWith("demo-")) return;
    try {
      const response = await fetch(
        `/api/unplaced?locationId=${encodeURIComponent(requestedLocationId)}&date=${encodeURIComponent(requestedDate)}`,
        { cache: "no-store" }
      );
      const data = await readJson<UnplacedResponse>(response);
      if(generation!==latest.current)return;
    if (!response.ok) throw new Error(data.error || "Unplaced assignments could not be loaded.");
      setUnplacedAssignments(data.unplacedAssignments ?? []);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Unplaced assignments could not be loaded.");
    }
  }

  async function loadCallOuts(requestedLocationId = locationId, requestedDate = selectedDate, dayStaff: ScheduleStaff[] = staff, savedCells: ScheduleAssignment[] = []) {
    const generation=latest.current;
    if (!requestedLocationId || requestedLocationId.startsWith("demo-")) {
      setCallOutStaffIds([]);
      setSavedCallOutStaffIds([]);
      setFullDayCallOutStaffIds([]);
      setCallOutClientIds([]);
      setSavedCallOutClientIds([]);
      return;
    }

    const response = await fetch(
      `/api/call-outs?locationId=${encodeURIComponent(requestedLocationId)}&date=${encodeURIComponent(requestedDate)}`,
      { cache: "no-store" }
    );
    const data = await readJson<CallOutResponse>(response);
    if(generation!==latest.current)return;
    if (!response.ok) throw new Error(data.error || "Saved call-outs could not be loaded.");
    const ids = data.selectedStaffIds ?? [];
    setCallOutStaffIds(ids);
    setSavedCallOutStaffIds(ids);
    setFullDayCallOutStaffIds((data.fullDayStaffIds ?? []).filter((id) => !savedCells.some(cell=>String(cell.staffId)===id)&&dayStaff.some((person) => person.id === id && person.availableSlots.length === 0)));
    const clientResponse = await fetch(`/api/client-call-outs?locationId=${encodeURIComponent(requestedLocationId)}&date=${encodeURIComponent(requestedDate)}`, { cache: "no-store" });
    const clientData = await readJson<ClientCallOutResponse>(clientResponse);
    if(generation!==latest.current)return;
    if (!clientResponse.ok) throw new Error(clientData.error || "Client call-outs could not be loaded.");
    setCallOutClientIds(clientData.selectedClientIds ?? []);
    setSavedCallOutClientIds(clientData.selectedClientIds ?? []);
  }

  async function loadAttendance(loc = locationId, day = selectedDate) {
    const generation=latest.current;
    if (!loc || loc.startsWith("demo-")) { setAttendance([]); setSavedAttendance([]); return; }
    const response = await fetch(`/api/attendance-overrides?locationId=${encodeURIComponent(loc)}&date=${encodeURIComponent(day)}`, { cache: "no-store" });
    const data = await readJson<{ overrides?: typeof attendance; error?: string }>(response);
    if(generation!==latest.current)return;
    if (!response.ok) throw new Error(data.error || "Attendance overrides could not be loaded.");
    setAttendance(data.overrides ?? []);
    setSavedAttendance(data.overrides ?? []);
  }

  async function loadSchedule(requestedLocationId = locationId, requestedDate = selectedDate) {
    const requestId=++latest.current;
    if (!requestedLocationId || !requestedDate) return;
    if (requestedLocationId.startsWith("demo-")) {
      loadDemoSchedule();
      return;
    }

    try {
      setLoading(true);
      const response = await fetch(
        `/api/schedule?locationId=${encodeURIComponent(requestedLocationId)}&date=${encodeURIComponent(requestedDate)}`,
        { cache: "no-store" }
      );
      const data = await readJson<ScheduleResponse>(response);
      if(requestId!==latest.current)return;
      if (!response.ok) throw new Error(data.error || "Schedule could not be loaded.");
      setSync({importedHours:data.importedHours,time:new Date().toLocaleTimeString(),connected:!!data.connected,review:data.review});
      const roleOrder:Record<string,number>={BT:0,RBT:0,INTERN:1,OFFICE_MANAGER:2,BCBA:3,OTHER:4,DIRECTOR:5};
      const nextStaff = [...(data.staff ?? [])].sort((a,b)=>(roleOrder[a.role??""]??6)-(roleOrder[b.role??""]??6));
      const nextAssignments = data.assignments ?? [];
      setStaff(nextStaff);
      setRosterStaff(data.rosterStaff ?? []);
      setClients(data.clients ?? []);
      setEvents(data.clientEvents??[]);
      setInitialGrid(buildGrid(nextStaff, nextAssignments));
      setRequiredClientSlots(data.requiredClientSlots ?? 0);
      setGridVersion((current) => current + 1);
      await Promise.all([
        loadUnplacedAssignments(requestedLocationId, requestedDate),
        loadCallOuts(requestedLocationId, requestedDate, nextStaff,nextAssignments),
        loadAttendance(requestedLocationId, requestedDate),
      ]);
      if(requestId!==latest.current)return;
      setSchedulerWarnings([]);
      const recentDates = data.recentSavedScheduleDates ?? [];
      if(data.calendarWarnings?.length){setSchedulerWarnings(data.calendarWarnings);setShowSchedulerWarnings(true);}
      setStatusMessage(
        nextAssignments.length === 0 && recentDates.length > 0
          ? `No saved assignments exist for ${requestedDate}. Other saved schedules still exist in MongoDB on recent dates: ${recentDates.join(", ")}.`
          : `Loaded ${nextAssignments.length} saved assignment${nextAssignments.length === 1 ? "" : "s"}. ${data.requiredClientSlots ?? 0} client blocks require coverage.`
      );
    } catch (error) {
      if(requestId!==latest.current)return;
      setSync({connected:true,time:"",review:[]});
      setStaff([]);setClients([]);setRosterStaff([]);setInitialGrid([]);setSavedAttendance([]);setSchedulerWarnings([]);setEvents([]);setUnplacedAssignments([]);
      setStatusMessage(error instanceof Error ? error.message : "The live schedule could not be loaded. Try refreshing.");
    } finally {
      if(requestId===latest.current)setLoading(false);
    }
  }

  async function clearSelectedDay(){
    if(working||loading||demoMode||!sync.time)return;
    const call=async(action:"preview"|"delete",revision?:string)=>{
      const response=await fetch("/api/schedule/day",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({locationId,date:selectedDate,action,revision})});
      const data=await readJson<{count:number;gaps:number;protectedCount:number;revision:string;error?:string}>(response);
      if(!response.ok)throw Error(data.error||"Day could not be cleared.");
      return data;
    };
    setWorking(true);
    try{
      const preview=await call("preview");
      if(!preview.count&&!preview.gaps){setStatusMessage("There are no saved assignments or open items for this day.");return;}
      if(!await confirmation.ask({eyebrow:"DELETE SCHEDULE",title:"Clear "+locationName+" on "+selectedDate+"?",
        message:"Delete "+preview.count+" assignments, including "+preview.protectedCount+" manual or locked blocks, and close "+preview.gaps+" unplaced items? Attendance, appointments, templates and other days stay unchanged. Grid Undo cannot restore this day.",
        confirmLabel:"Delete schedule",cancelLabel:"Cancel"}))return;
      await call("delete",preview.revision);
      window.dispatchEvent(new Event("sos:refresh"));
    }catch(error){setStatusMessage(error instanceof Error?error.message:"Could not clear the selected day.");}
    finally{setWorking(false);}
  }

  function toggleManualMode() {
    setManualMode((current) => {
      const next = !current;
      setStatusMessage(
        next
          ? "Manual Mode is on. Occupied cells and gray availability boundaries can be changed after an in-app override confirmation."
          : "Auto-safe mode is on. Existing assignments and gray unavailable boundaries are protected."
      );
      if (!next) setPlacementRecord(null);
      return next;
    });
  }

  function handleConflict(message: string) {
    setStatusMessage(message);
  }

  function handleDisplacedAssignment(assignment: string) {
    if (!demoMode || !/\s1:1$/i.test(assignment.trim())) return;
    setUnplacedAssignments((current) => [
      ...current,
      {
        id: `demo-unplaced-${Date.now()}-${current.length}`,
        clientId: null,
        clientCode: assignment.replace(/\s+1:1$/i, "").split(/\s+/)[0],
        clientColor: null,
        displayText: assignment,
        originalStaffId: null,
        originalStartTime: "",
        reason: "Displaced during preview mode.",
        origin: "MANUAL_DISPLACEMENT",
      },
    ]);
  }

  async function saveDisplacedAssignments(mutations: ScheduleGridMutation[]) {
    if (demoMode) return;
    const displacedMutations = mutations.filter((mutation) => {
      if (mutation.stagedInScratch) return false;
      const previousClientId = mutation.previousCell.clientId;
      if (mutation.previousCell.assignmentType !== "CLIENT_1_TO_1" || !previousClientId) return false;
      const sameClientRemains =
        mutation.nextCell.assignmentType === "CLIENT_1_TO_1" &&
        mutation.nextCell.clientId === previousClientId;
      if (sameClientRemains) return false;
      return !clientWasMovedInsideBatch(previousClientId, mutations);
    });

    for (const mutation of displacedMutations) {
      const response = await fetch("/api/unplaced", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          locationId,
          date: selectedDate,
          clientId: mutation.previousCell.clientId ?? null,
          displayText: mutation.previousCell.text,
          originalStaffId: mutation.staffId,
          originalStartTime: mutation.startTime,
          reason: "Displaced by a confirmed manager schedule change.",
        }),
      });
      const data = await readJson<UnplacedResponse>(response);
      if (!response.ok) throw new Error(data.error || "A displaced assignment could not be saved to the tray.");
    }
  }

  async function sendBatchRequest(mutations: ScheduleGridMutation[], force: boolean) {
    const response = await fetch("/api/schedule/batch", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        locationId,
        date: selectedDate,
        force,
        changes: mutations.map((mutation) => ({
          staffId: mutation.staffId,
          startTime: mutation.startTime,
          assignmentType: mutation.nextCell.assignmentType,
          text: mutation.nextCell.text,
          clientId: mutation.nextCell.clientId ?? null,
        })),
      }),
    });
    const data = await readJson<BatchResponse>(response);
    return { response, data };
  }

  async function persistGridMutations(mutations: ScheduleGridMutation[], allowForce: boolean): Promise<boolean> {
    if (demoMode) {
      setStatusMessage(`${mutations.length} preview cell change(s) applied locally. Preview changes are not saved.`);
      return true;
    }

    try {
      let { response, data } = await sendBatchRequest(mutations, false);
      if (response.status === 409 && data.requiresConfirmation && data.conflicts?.length && allowForce) {
        const onlyUnavailableConflicts = data.conflicts.every((conflict) => conflict.code === "STAFF_UNAVAILABLE");
        const boundaryAlreadyConfirmed = mutations.some((mutation) => mutation.managerConfirmedBoundaryOverride);
        const sameTimeSwapAlreadyConfirmed = mutations.some(
          (mutation) => mutation.managerConfirmedSameTimeSwap
        );

        if (
          sameTimeSwapAlreadyConfirmed ||
          (onlyUnavailableConflicts && boundaryAlreadyConfirmed)
        ) {
          ({ response, data } = await sendBatchRequest(mutations, true));
        } else {
          const details = data.conflicts.map((conflict, index) => `${index + 1}. ${conflict.message}`).join("\n");
          const confirmed = await confirmation.ask({
            eyebrow: "SCHEDULING RULE CONFLICT",
            title: "Override scheduling rule conflict?",
            message: `${details}\nChoose Override only if you intentionally want to save this manager exception.`,
            confirmLabel: "Override",
            cancelLabel: "Cancel",
          });
          if (!confirmed) {
            setStatusMessage("Manual override canceled. The schedule was not changed.");
            return false;
          }
          ({ response, data } = await sendBatchRequest(mutations, true));
        }
      }

      if (!response.ok) {
        setStatusMessage(data.conflicts?.[0]?.message || data.error || "The schedule change could not be saved.");
        return false;
      }

      await saveDisplacedAssignments(mutations);
      await loadUnplacedAssignments();
      const conflictSuffix = data.conflicts?.length
        ? ` ${data.conflicts.length} conflict(s) were saved as explicit manager overrides.`
        : "";
      setStatusMessage(`${data.updatedCount ?? mutations.length} schedule cell change(s) saved to MongoDB.${conflictSuffix}`);
      return true;
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "The schedule change could not be saved.");
      return false;
    }
  }

  async function resolveUnplaced(unplacedId: string) {
    if (demoMode) {
      setUnplacedAssignments((current) => current.filter((assignment) => assignment.id !== unplacedId));
      setPlacementRecord(null);
      setDetailsRecord(null);
      return;
    }

    const response = await fetch("/api/unplaced", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locationId, unplacedId }),
    });
    const data = await readJson<UnplacedResponse>(response);
    if (!response.ok) throw new Error(data.error || "The unplaced assignment could not be resolved.");
    setPlacementRecord(null);
    setDetailsRecord(null);
    await loadUnplacedAssignments();
  }

  function beginPlacement(record: UnplacedRecord) {
    setManualMode(true);
    setPlacementRecord(record);
    setStatusMessage(`${record.displayText} is ready to place. Drag it onto the calendar or click a destination cell.`);
  }

  function beginUnplacedDrag(event: DragEvent<HTMLButtonElement>, record: UnplacedRecord) {
    beginPlacement(record);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", record.displayText);
    event.dataTransfer.setData("application/x-sos-unplaced-id", record.id);
  }

  async function completePlacement() {
    if (!placementRecord) return;
    try {
      const placedText = placementRecord.displayText;
      await resolveUnplaced(placementRecord.id);
      setStatusMessage(`${placedText} was placed and removed from the Unplaced tray.`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "The unplaced assignment could not be marked resolved.");
    }
  }

  async function saveTimedAttendance() {
    if (demoMode) { setStatusMessage("Attendance changes cannot be saved in preview mode."); return; }
    try {
      setWorking(true);
      const type = callOutTab === "staff" ? "staff" : "client";
      const response = await fetch("/api/attendance-overrides", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId, date: selectedDate, personType: type,
          previous:savedAttendance.filter(r=>r.personType===type), overrides: attendance.filter((item) => item.personType === type) }),
      });
      const data = await readJson<{error?:string;message:string}>(response);
      if(!response.ok)throw Error(data.error||"Attendance could not be saved.");
      setShowCallOutPanel(false);
      await loadSchedule();
      setStatusMessage(data.message);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Saving attendance failed.");
    } finally { setWorking(false); }
  }

  function toggleCallOutStaff(staffId: string) {
    setCallOutStaffIds((current) => current.includes(staffId) ? current.filter((id) => id !== staffId) : [...current, staffId]);
  }

  function closeCallOutPanel() {
    setCallOutClientIds(savedCallOutClientIds);
    setCallOutStaffIds(savedCallOutStaffIds);
    setShowCallOutPanel(false);
  }

  function toggleCallOutClient(clientId: string) {
    setCallOutClientIds((current) => current.includes(clientId) ? current.filter((id) => id !== clientId) : [...current, clientId]);
  }

  async function saveClientCallOuts() {
    if (demoMode) { setStatusMessage("Client call-outs cannot be saved in demo mode."); return; }
    try {
      setWorking(true);
      const response = await fetch("/api/client-call-outs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locationId, date: selectedDate, clientIds: callOutClientIds }) });
      const data = await readJson<ClientCallOutResponse>(response);
      if (!response.ok) throw new Error(data.error || "Client call-outs could not be saved.");
      const ids = data.selectedClientIds ?? callOutClientIds;
      setCallOutClientIds(ids);
      setSavedCallOutClientIds(ids);
      setShowCallOutPanel(false);
      await loadSchedule();
      setStatusMessage("Client call-outs saved. Review conflicts before running Minimal Fix.");
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Failed to save client call-outs.");
    } finally { setWorking(false); }
  }

  async function saveCallOuts() {
    if (demoMode) {
      setShowCallOutPanel(false);
      setCallOutStaffIds([]);
      setSavedCallOutStaffIds([]);
      setFullDayCallOutStaffIds([]);
      setStatusMessage("Call-outs are not persisted in preview mode.");
      return;
    }
    if (!locationId) {
      setStatusMessage("Choose a location before saving call-outs.");
      return;
    }

    try {
      setWorking(true);
      setStatusMessage("Saving call-out selections to MongoDB...");
      const response = await fetch("/api/call-outs", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          locationId,
          date: selectedDate,
          staffIds: callOutStaffIds,
        }),
      });
      const data = await readJson<CallOutResponse>(response);
      if (!response.ok) throw new Error(data.error || "Call-outs could not be saved.");

      const selectedIds = data.selectedStaffIds ?? callOutStaffIds;
      const fullDayIds = data.fullDayStaffIds ?? selectedIds;
      setCallOutStaffIds(selectedIds);
      setSavedCallOutStaffIds(selectedIds);
      setFullDayCallOutStaffIds(fullDayIds);
      setShowCallOutPanel(false);

      const added = data.addedCount ?? 0;
      const removed = data.removedCount ?? 0;
      const scheduleSyncMessage = " Saved assignments are unchanged. Review conflicts before running Minimal Fix.";
      await loadSchedule();

      setStatusMessage(
        `${selectedIds.length} staff call-out${selectedIds.length === 1 ? "" : "s"} saved for ${selectedDate}. ${added} added, ${removed} removed. ${fullDayIds.length} full-day call-out column${fullDayIds.length === 1 ? "" : "s"} hidden from the staff grid.${scheduleSyncMessage}`
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Call-outs could not be saved.");
    } finally {
      setWorking(false);
    }
  }

  async function requestAutoGenerate() {
    if (demoMode) {
      loadDemoSchedule();
      setStatusMessage("A sample day was regenerated locally in preview mode.");
      return;
    }
    try {
      setWorking(true);
      setStatusMessage("Generating the day from shifts, attendance, call-outs, fixed events, relationships, breaks, teams, and clinic rules...");
      const response = await fetch("/api/schedule/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId, date: selectedDate }),
      });
      const data = await readJson<GenerateResponse>(response);
      if (!response.ok) throw new Error(data.error || "The schedule could not be generated.");
      await loadSchedule();
      const warningTexts = [...(data.calendarWarnings??[]), ...(data.warnings ?? [])].map((warning) => {
        if (typeof warning === "string") return warning;
        if (warning && typeof warning === "object") {
          const record = warning as { message?: string; code?: string; clientCode?: string; startTime?: string };
          return [record.code, record.clientCode, record.startTime, record.message].filter(Boolean).join(" — ") || JSON.stringify(warning);
        }
        return String(warning);
      });
      for(const id of data.unplacedBreakStaffIds??[]){
        warningTexts.push("Break still needed for "+(staff.find(person=>person.id===id)?.name??"an eligible staff member")+". No eligible opening or relief was found.");
      }
      setSchedulerWarnings(warningTexts);
      setShowSchedulerWarnings(warningTexts.length > 0);
      const summary = data.regenerationSummary;
      const changeDetails = summary ? ` Replaced ${summary.changed}, added ${summary.added}, removed ${summary.removed}, unchanged ${summary.unchanged}, protected ${summary.protected} block(s).` : "";
      setStatusMessage(`Auto Generate finished. ${formatMetrics(data.metrics)}${changeDetails}${warningTexts.length ? ` ${warningTexts.length} scheduler warning(s) listed below.` : ""}`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "The schedule could not be generated.");
    } finally {
      setWorking(false);
    }
  }

  async function requestGenerateWeek() {
    if (demoMode) {
      setStatusMessage("Week generation is disabled in preview mode.");
      return;
    }
    const startDate = getMonday(selectedDate);
    const endDate = addDays(startDate, 4);
    try {
      setWorking(true);
      setStatusMessage(`Generating work week ${startDate} through ${endDate}...`);
      const response = await fetch("/api/schedule/generate-range", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId, startDate, endDate }),
      });
      const data = await readJson<GenerateRangeResponse>(response);
      if (!response.ok) throw new Error(data.error || "The work week could not be generated.");
      const generatedDays = data.results?.filter((result) => !result.skipped).length ?? 0;
      await loadSchedule();
      const missing=(data.results??[]).filter(r=>r.unplacedBreakStaffIds?.length).map(r=>r.date+" ("+r.unplacedBreakStaffIds?.length+")");
      setStatusMessage(`${generatedDays} work-day schedule(s) generated for ${startDate} through ${endDate}. Manual locked assignments were preserved. ${missing.length?"Missed breaks by day · "+missing.join(", "):""}`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "The work week could not be generated.");
    } finally {
      setWorking(false);
    }
  }

  async function requestRepair() {
    if (demoMode) {
      setStatusMessage("Repair Schedule is available only with live clinic data.");
      return;
    }
    try {
      setWorking(true);
      setStatusMessage("Repairing only schedule areas affected by recorded staff call-outs, including removing automatic break blocks inside those call-out windows...");
      const response = await fetch("/api/schedule/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId, date: selectedDate }),
      });
      const data = await readJson<GenerateResponse>(response);
      if (!response.ok) throw new Error(data.error || "The schedule could not be repaired.");
      await loadSchedule();
      setStatusMessage(`Repair finished for ${data.affectedStaffIds?.length ?? 0} affected staff member(s). ${formatMetrics(data.metrics)}`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "The schedule could not be repaired.");
    } finally {
      setWorking(false);
    }
  }

  async function requestMinimalFix() {
    if (demoMode) {
      setStatusMessage("Minimal Fix is available only with live clinic data.");
      return;
    }

    try {
      setWorking(true);
      setStatusMessage(
        "Running Minimal Fix: Unplaced assignments first, then uncovered clients, automatic minimum-change overrides when needed, and final break repair..."
      );
      const response = await fetch("/api/schedule/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          locationId,
          date: selectedDate,
          mode: "COVERAGE",
        }),
      });
      const data = await readJson<GenerateResponse>(response);

      if (!response.ok) {
        throw new Error(
          data.error || "Minimal Fix could not repair the schedule."
        );
      }

      await loadSchedule();
      setSchedulerWarnings((data.unplacedBreakStaffIds??[]).map(id=>"Break still needed for "+(staff.find(person=>person.id===id)?.name??"an eligible staff member")));
      setShowSchedulerWarnings(Boolean(data.unplacedBreakStaffIds?.length));
      const remaining = data.unplacedRemainingCount ?? 0;
      const missingBreaks = data.unplacedBreakStaffIds?.length ?? 0;

      setStatusMessage(
        `Minimal Fix finished. ${data.resolvedUnplacedCount ?? 0}/${data.priorityUnplacedCount ?? 0} existing Unplaced block(s) resolved first; ${data.addedAssignmentCount ?? 0} block(s) added and ${data.removedAssignmentCount ?? 0} existing block(s) moved/replaced. ${formatMetrics(data.metrics)} ${remaining} Unplaced block(s) remain. ${missingBreaks === 0 ? "Required breaks are placed." : `${missingBreaks} eligible staff break(s) still need attention.`}`
      );
    } catch (error) {
      setStatusMessage(
        error instanceof Error
          ? error.message
          : "Minimal Fix could not repair the schedule."
      );
    } finally {
      setWorking(false);
    }
  }

  async function copyDay() {
    if (demoMode) {
      setStatusMessage("Copy Day is disabled in preview mode.");
      return;
    }
    if (!copySourceDate) {
      setStatusMessage("Choose a source date to copy.");
      return;
    }
    try {
      setWorking(true);
      setStatusMessage(`Copying ${copySourceDate} into ${selectedDate} and revalidating constraints...`);
      const response = await fetch("/api/schedule/copy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId, sourceDate: copySourceDate, targetDate: selectedDate }),
      });
      const data = await readJson<CopyDayResponse>(response);
      if (!response.ok) throw new Error(data.error || "The schedule day could not be copied.");
      setShowCopyPanel(false);
      await loadSchedule();
      setStatusMessage(`${data.copiedCount ?? 0} block(s) copied from ${copySourceDate}.${data.warnings?.length ? ` ${data.warnings.length} block(s) were skipped during target-date revalidation.` : ""}`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "The schedule day could not be copied.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="schedule-page" data-live-busy={working||loading} data-live-version={gridVersion}>
      <header className="page-header">
        <div>
          <p className="page-eyebrow">SOS CLINIC SCHEDULING</p>
          <h1>Daily Schedule</h1>
          <p className="page-subtitle">Excel-style 30-minute scheduling from 8:00 AM to 8:00 PM</p>
        </div>
        <div className="schedule-context-controls">
          <label className="field-label">
            Location
            <select value={locationId} disabled={working || loading} onChange={(event) => setLocationId(event.target.value)}>
              {locations.length === 0 && <option value="">No locations</option>}
              {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
          <label className="field-label">
            Date
            <input type="date" value={selectedDate} disabled={working} onChange={(event) => setSelectedDate(event.target.value)} />
          </label>
        </div>
      </header>

      {!demoMode&&<section className="toolbar-card" aria-label="Availability">
        <div className="toolbar-group">
          <select aria-label="Clinic availability source" disabled={loading||working||!locationId} value={sync.connected?"CONNECTED":"MANUAL"} onChange={e=>void updateAvailability({source:e.target.value})}>
            <option value="CONNECTED">Connected Call-Out Calendar</option><option value="MANUAL">Manual Schedule Information</option>
          </select>
          <span role="status">{loading?"Refreshing…":sync.connected?locationName+" Call-Out Calendar · "+(sync.time?"Last synced "+sync.time:"Sync unavailable"):"Manual availability · "+locationName}</span>
          <button className="button button-secondary" disabled={loading||working||!locationId} onClick={()=>void loadSchedule()}>Refresh Availability</button>
          <button className="button button-secondary" onClick={async()=>{await fetch("/api/session",{method:"DELETE"});window.location.assign("/login")}}>Sign out</button>
        </div>
        {sync.connected&&!!sync.importedHours?.length&&<details><summary>Imported hours before manager overrides ({sync.importedHours.length})</summary>
          <ul style={{maxHeight:240,overflowY:"auto"}}>{sync.importedHours.map((row,i)=><li key={i}>{row}</li>)}</ul></details>}
        {!!savedAttendance.length&&<details><summary>Manager overrides ({savedAttendance.length})</summary>{savedAttendance.map((r,i)=><div key={i}>{(r.personType==="staff"?rosterStaff:clients).find(p=>p.id===r.personId)?.name||r.personType} · {r.mode} {r.startTime}–{r.endTime}</div>)}</details>}
        {!!sync.review?.length&&<details><summary>Review calendar profiles ({sync.review.length})</summary>
        {sync.review.map(row=><form key={row.kind+row.id} onSubmit={e=>{e.preventDefault();void updateAvailability({choice:{id:row.id,kind:row.kind,target:new FormData(e.currentTarget).get("target")}})}}>
          <label>{row.name} · {row.kind} #{row.id} <select required name="target" defaultValue=""><option value="">Choose a profile</option>{row.options.map(o=><option key={o.id} value={o.id}>{o.name} · {o.id.slice(-6)}</option>)}<option value="new">Create separate profile</option></select></label>
          <button className="button button-secondary" disabled={working||loading}>Confirm link</button>
        </form>)}</details>}
      </section>}
      <section className="toolbar-card" aria-label="Schedule actions">
        <div className="toolbar-group">
          <button type="button" className="button button-secondary" disabled={working || loading || (rosterStaff.length === 0 && clients.length === 0)} onClick={() => { window.location.href = `/attendance?locationId=${encodeURIComponent(locationId)}&date=${encodeURIComponent(selectedDate)}`; }}>Call In / Call Out</button>
          <button type="button" className="button button-secondary" disabled={working || loading || staff.length === 0} onClick={() => void requestRepair()}>Repair Schedule</button>
          <button
            type="button"
            className="button button-secondary"
            disabled={working || loading || staff.length === 0}
            onClick={() => void requestMinimalFix()}
            title="Fix Unplaced and uncovered client blocks with the fewest schedule changes. Protected assignments must be reviewed separately."
          >
            Minimal Fix
          </button>
          <button type="button" className="button button-secondary" disabled={working || loading} onClick={() => setShowCopyPanel((open) => !open)}>Copy Day</button>
          <button type="button" className="button button-secondary" style={{color:"#983445"}} disabled={working||loading||demoMode||!sync.time} onClick={()=>void clearSelectedDay()}>{selectedDate===getTodayForDateInput()?"Delete today’s schedule":"Delete selected day"}</button>
        </div>
        <div className="toolbar-group">
          <button type="button" className={`button ${manualMode ? "button-warning" : "button-secondary"}`} disabled={working || loading || staff.length === 0} onClick={toggleManualMode}>Manual Mode: {manualMode ? "On" : "Off"}</button>
          <button type="button" className="button button-secondary" disabled={working || loading || !sync.time} onClick={() => void requestGenerateWeek()}>Auto Generate Week</button>
          {onGenerate&&<button type="button" className="button button-primary" disabled={working||loading||demoMode||!locationId||!sync.time} data-live-generate="true" onClick={onGenerate}>✦ AI Generate</button>}
          <button type="button" className="button button-primary" disabled={working || loading || staff.length === 0} onClick={() => void requestAutoGenerate()}>{working ? "Working..." : "Auto Generate Day"}</button>
        </div>
      </section>

      {showCopyPanel && (
        <section className="callout-panel">
          <div className="panel-heading-row">
            <div><h2>Copy Schedule into {selectedDate}</h2><p>The copied day is revalidated against the target date.</p></div>
            <button type="button" className="button button-secondary" onClick={() => setShowCopyPanel(false)}>Close</button>
          </div>
          <div className="form-grid form-grid-compact">
            <label className="form-field"><span>Copy from date</span><input type="date" value={copySourceDate} onChange={(event) => setCopySourceDate(event.target.value)} /></label>
          </div>
          <button type="button" className="button button-primary" disabled={working || !copySourceDate} onClick={() => void copyDay()}>Copy and Revalidate</button>
        </section>
      )}

      {showCallOutPanel && (
        <section className="callout-panel">
          <div className="panel-heading-row">
            <div><h2>Attendance Changes for {selectedDate}</h2>
              <p>Call In adds availability even without a regular shift. Call Out blocks the selected period. Whole day means 8 AM–8 PM.</p></div>
            <button className="button button-secondary" type="button" disabled={working} onClick={() => { setAttendance(savedAttendance); setShowCallOutPanel(false); }}>Close</button>
          </div>
          <div role="tablist" style={{ display: "flex", gap: 12, marginBottom: 16 }}>
            <button type="button" role="tab" aria-selected={callOutTab === "staff"} className={callOutTab === "staff" ? "button button-primary" : "button button-secondary"} onClick={() => setCallOutTab("staff")}>Staff</button>
            <button type="button" role="tab" aria-selected={callOutTab === "clients"} className={callOutTab === "clients" ? "button button-primary" : "button button-secondary"} onClick={() => setCallOutTab("clients")}>Clients</button>
          </div>
          <div className="callout-staff-list">
            {(callOutTab === "staff" ? rosterStaff : clients.map((client) => ({ id: client.id, name: client.code }))).map((person) => {
              const type = callOutTab === "staff" ? "staff" : "client";
              const row = attendance.find((item) => item.personType === type && item.personId === person.id);
              const update = (patch: { mode?: "IN" | "OUT"; startTime?: string; endTime?: string }) => setAttendance((current) => {
                const other = current.filter((item) => !(item.personType === type && item.personId === person.id));
                const updated: (typeof attendance)[number] = { personId: person.id, personType: type as "staff" | "client", mode: "OUT", startTime: "08:00", endTime: "20:00", ...row, ...patch };
                return [...other, updated];
              });
              const allDay = row?.startTime === "08:00" && row.endTime === "20:00";
              return <div className="checkbox-card" key={person.id} style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "stretch", minWidth: 210 }}>
                <strong>{person.name}</strong>
                <select disabled={working} aria-label={`Attendance status for ${person.name}`} value={row?.mode ?? "NONE"}
                  onChange={(event) => event.target.value === "NONE"
                    ? setAttendance((current) => current.filter((item) => !(item.personType === type && item.personId === person.id)))
                    : update({ mode: event.target.value as "IN" | "OUT" })}>
                  <option value="NONE">Normal schedule</option>
                  <option value="IN">Call In</option>
                  <option value="OUT">Call Out</option>
                </select>
                {row && <>
                  <label><input type="checkbox" checked={allDay} disabled={working}
                    onChange={(event) => update(event.target.checked ? { startTime: "08:00", endTime: "20:00" } : { startTime: "08:00", endTime: "12:00" })} /> Whole day (8 AM–8 PM)</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input type="time" min="08:00" max="19:59" step={60} aria-label={`Start for ${person.name}`} disabled={working || allDay}
                      value={row.startTime} style={{ width: "50%", minWidth: 0 }} onChange={(event) => update({ startTime: event.target.value })} />
                    <input type="time" min="08:01" max="20:00" step={60} aria-label={`End for ${person.name}`} disabled={working || allDay}
                      value={row.endTime} style={{ width: "50%", minWidth: 0 }} onChange={(event) => update({ endTime: event.target.value })} />
                  </div>
                </>}
              </div>;
            })}
          </div>
          <button type="button" className="button button-primary" disabled={working} onClick={() => void saveTimedAttendance()}>{working ? "Saving..." : `Save ${callOutTab === "staff" ? "Staff" : "Client"} Attendance`}</button>
        </section>
      )}

      {false && showCallOutPanel && (
        <section className="callout-panel">
          <div className="panel-heading-row">
            <div>
              <h2>Call Outs for {selectedDate}</h2>
              <p>Check people who are out today; uncheck them to restore their availability. Each tab is saved independently.</p>
            </div>
            <button type="button" className="button button-secondary" disabled={working} onClick={closeCallOutPanel}>Close</button>
          </div>
          <div role="tablist" aria-label="Call-out type" style={{ display: "flex", gap: 12, marginBottom: 16 }}>
            <button type="button" role="tab" aria-selected={callOutTab === "staff"} className={callOutTab === "staff" ? "button button-primary" : "button button-secondary"} onClick={() => setCallOutTab("staff")}>Staff Call Outs ({callOutStaffIds.length})</button>
            <button type="button" role="tab" aria-selected={callOutTab === "clients"} className={callOutTab === "clients" ? "button button-primary" : "button button-secondary"} onClick={() => setCallOutTab("clients")}>Client Call Outs ({callOutClientIds.length})</button>
          </div>
          {callOutTab === "staff" ? <div className="callout-staff-list">
            {staff.map((staffMember) => (
              <label key={staffMember.id} className="checkbox-card">
                <input type="checkbox" disabled={working} checked={callOutStaffIds.includes(staffMember.id)} onChange={() => toggleCallOutStaff(staffMember.id)} />
                <span>
                  {staffMember.name}
                  {fullDayCallOutStaffIds.includes(staffMember.id) && (
                    <small>Hidden from the daily grid</small>
                  )}
                </span>
              </label>
            ))}
          </div> : <div className="callout-staff-list">
            {clients.map((client) => <label key={client.id} className="checkbox-card">
              <input type="checkbox" disabled={working} checked={callOutClientIds.includes(client.id)} onChange={() => toggleCallOutClient(client.id)} />
              <span>{client.code}{client.name !== client.code ? ` — ${client.name}` : ""}{savedCallOutClientIds.includes(client.id) && <small>Marked absent today</small>}</span>
            </label>)}
          </div>}
          <button type="button" className="button button-primary" disabled={working} onClick={() => void (callOutTab === "staff" ? saveCallOuts() : saveClientCallOuts())}>{working ? "Saving..." : `Save ${callOutTab === "staff" ? "Staff" : "Client"} Call Outs`}</button>
        </section>
      )}

      {schedulerWarnings.length > 0 && (
        <section className="section-card" aria-label="Scheduler warnings" style={{ marginBottom: 12 }}>
          <div className="panel-heading-row">
            <div>
              <h2>Scheduler Warnings ({schedulerWarnings.length})</h2>
              <p>Review the exact issues from the most recent Auto Generate Day run.</p>
            </div>
            <button type="button" className="button button-secondary"
              aria-expanded={showSchedulerWarnings}
              onClick={() => setShowSchedulerWarnings((open) => !open)}>
              {showSchedulerWarnings ? "Hide Warnings" : "View Warnings"}
            </button>
          </div>
          {showSchedulerWarnings && (
            <ol style={{ margin: "12px 0", paddingLeft: 28, lineHeight: 1.7 }}>
              {schedulerWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
            </ol>
          )}
        </section>
      )}

      <section className="schedule-status-bar" aria-live="polite">
        <strong>{locationName}</strong>
        <span>{selectedDate}</span>
        <span>{requiredClientSlots} client blocks required</span>
        <span>{staff.filter((staffMember) => !staffMember.onHold).length} working staff</span>
        {staff.some((staffMember) => staffMember.onHold) && (
          <span>{staff.filter((staffMember) => staffMember.onHold).length} on hold (excluded)</span>
        )}
        <span>{manualMode ? "Manual override enabled" : "Auto-safe enabled"}</span>
        {fullDayCallOutStaffIds.length > 0 && (
          <span>
            {fullDayCallOutStaffIds.length} full-day call-out
            {fullDayCallOutStaffIds.length === 1 ? "" : "s"} hidden
          </span>
        )}
        {!demoMode && <span style={{background:"#e0f5f2",color:"#14534e",borderRadius:20,padding:"6px 12px",fontWeight:600}}>{liveStatus}</span>}
        <span role="status">{statusMessage}</span>
      </section>

      <div className="schedule-layout">
        <section className="schedule-card">
          {loading ? (
            <div className="empty-state">Loading schedule...</div>
          ) : staff.length === 0 ? (
            <div className="empty-state">No active staff are available for this date.</div>
          ) : visibleStaff.length === 0 ? (
            <div className="empty-state">
              All active staff are marked as full-day call-outs for this date.
            </div>
          ) : (
            <>
              {hiddenCallOutStaffNames.length > 0 && (
                <div className="notice warning-notice">
                  <strong>
                    Hidden full-day call-out{hiddenCallOutStaffNames.length === 1 ? "" : "s"}:
                  </strong>{" "}
                  {hiddenCallOutStaffNames.join(", ")}. They remain in Staff and will
                  automatically return to this grid on other dates or when the
                  call-out is removed.
                </div>
              )}
              <ScheduleGridEnhanced
              key={`${locationId}-${selectedDate}-${gridVersion}-${fullDayCallOutStaffIds.join("-")}`}
              orderKey={"sos-columns-"+locationId+"-"+selectedDate}
              staff={visibleStaff}
              clients={clients.map((client) => ({ id: client.id, code: client.code }))}
              initialGrid={visibleGrid}
              events={events}
              manualMode={manualMode}
              placementCell={placementCell}
              onPlacementComplete={completePlacement}
              onConflict={handleConflict}
              onDisplacedAssignment={handleDisplacedAssignment}
              onMutations={persistGridMutations}
            />
            </>
          )}
        </section>

        <aside className={`unplaced-tray ${styles.tray}`}>
          <div className={styles.trayHeader}>
            <div>
              <h2>Unplaced Assignments</h2>
              <p>Drag a client block into the calendar, or click it for details.</p>
            </div>
            <span className={styles.countBadge}>{unplacedAssignments.length}</span>
          </div>

          {placementRecord && (
            <div className="notice warning-notice">
              <strong>Placement mode: {unplacedLabel(placementRecord)}</strong>
              <p>Drop the block onto a calendar cell or click a destination.</p>
              <button type="button" className="button button-secondary button-small" onClick={() => setPlacementRecord(null)}>Cancel Placement</button>
            </div>
          )}

          {unplacedAssignments.length === 0 ? (
            <div className="empty-state">No unplaced assignments.</div>
          ) : (
            <div className={styles.blockList}>
              {unplacedAssignments.map((assignment) => (
                <div key={assignment.id} className={styles.blockRow}>
                  <button
                    type="button"
                    draggable={!working}
                    className={styles.unplacedBlock}
                    style={{ backgroundColor: assignment.clientColor || "#D9F4EE" }}
                    onClick={() => setDetailsRecord(assignment)}
                    onDragStart={(event) => beginUnplacedDrag(event, assignment)}
                    title="Drag this block onto the schedule, or click for details"
                  >
                    <strong>{unplacedLabel(assignment)}</strong>
                    <span>{unplacedReasonLabel(assignment)}</span>
                    {assignment.originalStartTime && <small>{assignment.originalStartTime}</small>}
                  </button>
                  <button type="button" className={`button button-primary button-small ${styles.placeButton}`} disabled={working} onClick={() => beginPlacement(assignment)}>Place</button>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>

      <ManagementModal
        open={Boolean(detailsRecord)}
        eyebrow="UNPLACED ASSIGNMENT"
        title={detailsRecord ? `${unplacedLabel(detailsRecord)} needs scheduling` : "Assignment details"}
        description="This block is not currently covered on the calendar."
        size="medium"
        onClose={() => setDetailsRecord(null)}
        footer={
          detailsRecord ? (
            <>
              <button type="button" className="button button-secondary" onClick={() => void resolveUnplaced(detailsRecord.id)}>Mark Covered</button>
              <button type="button" className="button button-primary" onClick={() => { beginPlacement(detailsRecord); setDetailsRecord(null); }}>Place on Calendar</button>
            </>
          ) : null
        }
      >
        {detailsRecord && (
          <div className={styles.detailsGrid}>
            <div><span>Client</span><strong>{detailsRecord.displayText}</strong></div>
            <div><span>Status</span><strong>Needs scheduling</strong></div>
            <div><span>Required time</span><strong>{detailsRecord.originalStartTime || "Flexible"}</strong></div>
            <div><span>Reason</span><strong>{detailsRecord.reason || "Coverage is currently missing."}</strong></div>
            <div><span>Source</span><strong>{detailsRecord.origin === "AUTO_UNCOVERED" ? "Automatic scheduler gap" : "Manager edit displacement"}</strong></div>
          </div>
        )}
      </ManagementModal>

      {confirmation.dialog}
    </div>
  );
}
