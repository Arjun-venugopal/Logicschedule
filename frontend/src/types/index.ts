export interface ProjectSubmission {
  id?: string;
  milestone: number;
  batchId?: string;
  batchName?: string;
  courseName?: string;
  projectTitle: string;
  projectLink: string;
  submissionDate: string;
  teacherRemarks?: string;
  teacherName?: string;
  teacherId?: string;
  status: 'Pending' | 'Link Submitted' | 'Reviewed';
  submittedAt?: string;
  updatedAt?: string;
}
