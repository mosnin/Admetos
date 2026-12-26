// Every interface glyph in the app, under the names the app uses. The drawings are Jiggicons, built from
// jiggicons.icons.json into the gitignored ./jiggicons folder by scripts/sync-jiggicons.mjs (this repository is
// public: paid drawings are never committed). Nothing else draws an icon. Icons in controls move on hover; icons
// in dense rows stay still (STANDARD section 10, icons.md section 3). Sound is never played from here.
import type { JiggiconComponent, JiggiconProps } from "jiggicons-react";
import * as J from "./jiggicons";

export type Icon = (props: JiggiconProps) => React.ReactNode;

function still(I: JiggiconComponent): Icon {
  return function StillIcon(props: JiggiconProps) {
    return <I animate="none" sound={false} {...props} />;
  };
}
function control(I: JiggiconComponent): Icon {
  return function ControlIcon(props: JiggiconProps) {
    return <I animate="hover" sound={false} {...props} />;
  };
}

export const Add = control(J.Add);
export const Agents = control(J.Agents);
export const ArrowRight = control(J.ArrowRight);
export const ArrowUp = control(J.ArrowUp);
export const ArrowUpRight = control(J.ArrowUpRight);
export const TrendUp = still(J.ArrowTrending);
export const TrendDown = still(J.ArrowTrendingDown);
export const Bell = control(J.Bell);
export const Billing = control(J.Receipt);
export const Bot = still(J.Bot);
export const Calendar = still(J.Calendar);
export const Cards = control(J.Money);
export const Chat = control(J.Message);
export const Check = control(J.Checkmark);
export const CheckCircle = still(J.CheckmarkCircle);
/** Podium's done and not-done marks (components/ui.tsx CheckCircle). */
export const CompletionCircle: Icon = (props) => <J.CheckmarkCircle animate="none" sound={false} variant="solid" {...props} />;
export const IncompleteCircle = still(J.CircleHint);
export const ErrorCircle = still(J.ErrorCircle);
export const Chart = still(J.DataBarVertical);
export const ChevronDown = control(J.ChevronDown);
export const ChevronLeft = control(J.ChevronLeft);
export const ChevronRight = control(J.ChevronRight);
export const ChevronUpDown = control(J.ChevronUpDown);
export const Clock = still(J.Clock);
export const Code = still(J.Code);
export const Connections = control(J.PlugConnected);
export const Copy = control(J.Copy);
export const Delete = control(J.Delete);
export const Dismiss = control(J.Dismiss);
export const Document = still(J.Document);
export const Download = control(J.Download);
export const Drive = control(J.Folder);
export const Star = still(J.Star);
export const Camera = still(J.Camera);
export const Music = still(J.MusicNote2);
export const Cube = still(J.Cube);
export const Calculator = still(J.Calculator);
export const Book = still(J.Book);
export const Edit = control(J.Edit);
export const Filter = control(J.Filter);
export const Help = control(J.QuestionCircle);
export const History = still(J.History);
export const Hourglass = still(J.Hourglass);
export const Open = control(J.Open);
export const Stopped = still(J.SubtractCircle);
/** Spins by CSS, never by the icon's own motion. */
export const Spinner = still(J.SpinnerArc);
export const Wallet = still(J.Wallet);
export const Folder = still(J.Folder);
export const Gauge = still(J.Gauge);
export const Globe = still(J.Globe);
export const Governance = control(J.ShieldCheckmark);
export const Home = control(J.Home);
export const Info = still(J.Info);
export const Key = still(J.Key);
export const Link = control(J.Link);
export const Lock = still(J.Lock);
export const Mail = still(J.Mail);
export const More = control(J.More);
export const Org = control(J.People);
export const PanelLeft = control(J.PanelLeft);
export const Pause = control(J.Pause);
export const Person = still(J.Person);
export const PersonAdd = control(J.PersonAdd);
export const Play = control(J.Play);
export const Script = still(J.Script);
export const Search = control(J.Search);
export const Send = control(J.Send);
export const Settings = control(J.Settings);
export const SignOut = control(J.SignOut);
export const Theme = control(J.DarkTheme);
export const Upload = control(J.Upload);
export const Warning = still(J.Warning);
export const Work = control(J.Briefcase);
