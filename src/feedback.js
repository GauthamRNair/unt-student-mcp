import { courseWork } from "./assignments.js";
import { CanvasRefused } from "./canvas.js";
import { toCentral } from "./dates.js";

const WITH_FEEDBACK = "include[]=submission_comments&include[]=rubric_assessment";

const mayBeRefused = async (answer) => {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof CanvasRefused)) throw error;
    return null;
  }
};

function comment(submission, { author_id, author_name, created_at, comment: text, attachments = [], media_comment }) {
  return {
    from: author_id === submission.user_id ? "the student" : (author_name ?? null),
    posted_at: toCentral(created_at),
    text: text ?? null,
    ...(attachments.length && { files: attachments.map((file) => file.display_name ?? file.filename) }),
    ...(media_comment && { recording: media_comment.url ?? true }),
  };
}

/** The rubric's rows with the marks for each. Rows that the teacher didn't mark have no points. */
function rubricMarks(marks, assignment) {
  // A teacher can hide the points of a rubric.
  const hidden = assignment?.rubric_settings?.hide_points;
  const row = (id, { description = null, points = null, ratings = [] } = {}) => {
    const mark = marks[id];
    return {
      criterion: description,
      ...(!hidden && { points: mark?.points ?? null, points_possible: points }),
      rating: ratings.find((rating) => rating.id === mark?.rating_id)?.description ?? null,
      ...(mark?.comments && { comment: mark.comments }),
    };
  };
  const rows = assignment?.rubric ?? [];
  // A teacher can change the rubric after grading, and those marks still count as feedback.
  const others = Object.keys(marks).filter((id) => !rows.some((criterion) => criterion.id === id));
  return [...rows.map((criterion) => row(criterion.id, criterion)), ...others.map((id) => row(id))];
}

const hasMarks = ({ rubric_assessment }) => Object.keys(rubric_assessment ?? {}).length > 0;

const present = (submission, assignment) => ({
  assignment_id: submission.assignment_id,
  name: assignment?.name ?? null,
  score: submission.score ?? null,
  points_possible: assignment?.points_possible ?? null,
  comments: (submission.submission_comments ?? []).map((item) => comment(submission, item)),
  rubric: hasMarks(submission) ? rubricMarks(submission.rubric_assessment, assignment) : [],
  url: assignment?.html_url ?? null,
});

/** Comments and rubric marks on one assignment. */
export async function assignmentFeedback(api, courseId, assignmentId) {
  const path = `/api/v1/courses/${courseId}/assignments/${assignmentId}`;
  const [submission, assignment] = await Promise.all([api.get(`${path}/submissions/self?${WITH_FEEDBACK}`), api.get(path)]);
  return present(submission, assignment);
}

/** Every assignment in a course that has comments or rubric marks. */
export async function courseFeedback(api, courseId) {
  const course = `/api/v1/courses/${courseId}`;
  const [listed, { assignments }] = await Promise.all([
    mayBeRefused(api.getList(`${course}/students/submissions?${WITH_FEEDBACK}&per_page=100`)),
    courseWork(api, courseId),
  ]);
  const notRead = [];
  // Once a course has ended, Canvas refuses the list but still answers for one assignment at a time.
  const readEach = () =>
    Promise.all(
      assignments.map(async ({ id }) => {
        const submission = await mayBeRefused(api.get(`${course}/assignments/${id}/submissions/self?${WITH_FEEDBACK}`));
        if (!submission) notRead.push(id);
        return submission;
      })
    );
  const submissions = (listed ?? (await readEach())).filter((item) => item && (item.submission_comments?.length || hasMarks(item)));
  const byId = new Map(submissions.map((submission) => [submission.assignment_id, submission]));
  const known = new Set(assignments.map(({ id }) => id));
  const inOrder = [...assignments, ...submissions.filter((item) => !known.has(item.assignment_id)).map((item) => ({ id: item.assignment_id }))];
  const feedback = await Promise.all(
    inOrder
      .filter(({ id }) => byId.has(id))
      .map(async (assignment) => {
        const submission = byId.get(assignment.id);
        // The list of assignments comes without rubrics, which are slow to read for all of them.
        const full = hasMarks(submission) ? await mayBeRefused(api.get(`${course}/assignments/${assignment.id}`)) : null;
        return present(submission, full ?? assignment);
      })
  );
  return { assignments_checked: assignments.length - notRead.length, ...(notRead.length && { not_read: notRead }), feedback };
}
