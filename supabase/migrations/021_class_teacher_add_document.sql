-- A grade's class teacher can add a document to their students' checklists
-- (then upload it, see 020). Admins can still add documents for anyone.
create policy "class teacher insert" on student_documents for insert to authenticated, anon
  with check ((select private.teaches_homeroom_of(student_id)));
