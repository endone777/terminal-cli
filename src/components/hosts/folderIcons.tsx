// Icons a folder of hosts can have instead of the plain folder.
import {
  Box,
  Briefcase,
  Cloud,
  Code,
  Database,
  FlaskConical,
  Globe,
  House,
  Server,
  Shield,
  type LucideIcon,
} from "lucide-react";

export const FOLDER_ICONS: Record<string, LucideIcon> = {
  server: Server,
  database: Database,
  cloud: Cloud,
  globe: Globe,
  briefcase: Briefcase,
  house: House,
  lab: FlaskConical,
  shield: Shield,
  code: Code,
  box: Box,
};
