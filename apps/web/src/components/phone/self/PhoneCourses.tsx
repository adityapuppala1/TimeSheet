/** My courses in the phone design: the one to go on with as the main card, the rest as rows. */
import { BookOpen, CheckCircle2, CirclePlay } from "lucide-react";
import { Link } from "react-router";
import type { HrMyLearningCourse } from "@timesheet/shared";
import { courseAbout, courseGroup, sharePercent, shareText } from "../../../lib/hr-learning";
import { trainingLine } from "../../../lib/hr-training";
import { TrainingStateBadge } from "../../training/TrainingParts";
import { Button } from "../../ui/button";
import { PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./self.css";

const path = (id: string) => `/app/learning/courses/${encodeURIComponent(id)}`;

/** The one begun, else the first one to do. */
export function nextCourse(courses: readonly HrMyLearningCourse[]): HrMyLearningCourse | undefined {
  return courses.find((c) => courseGroup(c) === "progress") ?? courses.find((c) => courseGroup(c) === "due");
}

const lineOf = (c: HrMyLearningCourse) => `${trainingLine(c)}${c.optional && c.completedOn === null ? " · Your choice" : ""}`;
/** As on the desktop's card: "to do" is what the heading already says. */
const badgeOf = (c: HrMyLearningCourse) => (c.state === "TO_DO" ? null : <TrainingStateBadge state={c.state} />);

function Main({ course }: Readonly<{ course: HrMyLearningCourse }>) {
  const words = course.share.done > 0 ? "Continue" : "Start";
  return (
    <article className="phone-card self-main" aria-label={course.title}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0">{course.title}</h3>
        {badgeOf(course)}
      </div>
      <p className="text-sm text-muted-foreground">{courseAbout(course)}</p>
      <p className="text-sm text-muted-foreground">{`${shareText(course.share)} · ${lineOf(course)}`}</p>
      <div className="self-bar" role="progressbar" aria-label={`Progress in ${course.title}`} aria-valuenow={sharePercent(course.share)} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${sharePercent(course.share)}%` }} />
      </div>
      <Button asChild className="self-wide">
        <Link to={path(course.courseId)} aria-label={`${words}: ${course.title}`}><CirclePlay className="mr-2 h-4 w-4" aria-hidden="true" />{words}</Link>
      </Button>
    </article>
  );
}

function Rows({ title, courses }: Readonly<{ title: string; courses: HrMyLearningCourse[] }>) {
  if (courses.length === 0) return null;
  return (
    <PhoneSection title={title} className="!mt-0">
      <PhoneList label={title}>
        {courses.map((c) => (
          <PhoneItem key={c.courseId} to={path(c.courseId)} icon={c.completedOn ? CheckCircle2 : BookOpen} tone={c.completedOn ? "good" : "main"} title={c.title} text={<>{courseAbout(c)}<br />{`${shareText(c.share)} · ${lineOf(c)}`}{c.state !== "TO_DO" && <span className="mt-1 block">{badgeOf(c)}</span>}</>} />
        ))}
      </PhoneList>
    </PhoneSection>
  );
}

export function PhoneCourses({ courses }: Readonly<{ courses: HrMyLearningCourse[] }>) {
  const main = nextCourse(courses);
  const rest = courses.filter((c) => c !== main);
  return (
    <>
      {main && <Main course={main} />}
      <Rows title="Also yours" courses={rest.filter((c) => courseGroup(c) !== "done")} />
      <Rows title="Done" courses={rest.filter((c) => courseGroup(c) === "done")} />
    </>
  );
}
