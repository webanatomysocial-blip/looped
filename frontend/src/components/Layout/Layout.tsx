import React from 'react';
import ProfileSetupPrompt from '../Employees/ProfileSetupPrompt';
import ExploreFeatures from './ExploreFeatures';
import Sidebar from './Sidebar';
import Header from './Header';
import CallManager from '../UI/CallManager';
import '../../css/Layout/Layout.css';
import { DialogHost } from '../UI/dialogs';

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="layout">
      <DialogHost />
      <Sidebar />
      <div className="layout__body">
        <Header />
        <main className="layout__main">{children}</main>
      </div>
      <CallManager />
      <ProfileSetupPrompt />
      <ExploreFeatures />
    </div>
  );
}
