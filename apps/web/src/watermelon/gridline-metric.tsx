// Adapted from Gridline Dashboard's WorkspaceCardItem by Watermelon UI (MIT).
import {ArrowUpRight, type LucideIcon} from "lucide-react";
import {Link} from "react-router";
import {Card, CardContent, CardHeader} from "@/components/ui/card";

type GridlineMetricProps = {
  title: string;
  value: number | undefined;
  detail: string;
  to: string;
  icon: LucideIcon;
  emphasis?: boolean;
};

export function GridlineMetric({title,value,detail,to,icon:Icon,emphasis}: GridlineMetricProps) {
  return <Link to={to} className="metric-link" data-emphasis={emphasis ?? false}>
    <Card className="metric-card">
      <CardHeader className="metric-header">
        <span className="metric-icon"><Icon size={17} aria-hidden="true"/></span>
        <span>{title}</span>
        <ArrowUpRight className="metric-arrow" size={15} aria-hidden="true"/>
      </CardHeader>
      <CardContent className="metric-content">
        <strong className="metric-value">{value ?? "—"}</strong>
        <small>{value===undefined?"Loading":detail}</small>
      </CardContent>
    </Card>
  </Link>;
}
